//! Runs Xray as root for "whole device" (TUN) mode on macOS and Linux.
//!
//! We ask the OS for the admin password once (osascript on macOS, pkexec /
//! polkit on Linux) and start a tiny root shell script that:
//!   * starts Xray with the config,
//!   * keeps it alive while a "run flag" file exists and the app is alive,
//!   * stops it as soon as the app deletes the flag (= disconnect) or quits/crashes.
//! That way disconnecting never needs a second password prompt.
//!
//! What runs as root must not be something another program of this user can swap while the
//! password prompt is open, so:
//!   * the script is handed over as text (`sh -c`), never as a file in the app's folder;
//!   * root writes only into a folder it makes itself under /tmp, never to a path in the app's
//!     folder, where a planted link could send the write anywhere on the disk. The log is
//!     opened once, before the folder is handed to the app's user (who alone can read it);
//!   * the config has been through `guard::checked_config` (no file settings).
//! The config itself still travels as a file only this user can read, and the Xray binary is
//! the app's own: a proper privileged helper would close those too.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::{Error, Result};

pub fn is_root() -> bool {
    unsafe { libc::geteuid() == 0 }
}

pub struct ElevatedCore {
    flag: PathBuf,
    cfg: PathBuf,
    log: PathBuf,
}

/// $0 is "umbra-runner"; LOGDIR must not exist yet (the app picks a random name for it).
const RUNNER: &str = r#"# umbra privileged runner: started by the umbra app, stops when the app says so.
FLAG="$1"; CFG="$2"; LOGDIR="$3"; XRAY="$4"; ASSETS="$5"; APPPID="$6"; APPUID="$7"
case "$APPUID" in ''|*[!0-9]*) exit 1 ;; esac
export XRAY_LOCATION_ASSET="$ASSETS"
umask 077
# A new folder of root's own: mkdir fails if anything (a link, too) is already there
mkdir "$LOGDIR" || exit 1
exec 3>"$LOGDIR/tun.log" || exit 1
# Only the app's user reads the log. The file first, while the folder is still root's alone;
# after that everything is written through the open file, whatever happens to the folder
chown -h "$APPUID" "$LOGDIR/tun.log" && chown -h "$APPUID" "$LOGDIR"
"$XRAY" run -c "$CFG" >&3 2>&1 &
XPID=$!
( sleep 4; rm -f "$CFG" ) 3>&- &
while [ -f "$FLAG" ] && kill -0 "$APPPID" 2>/dev/null && kill -0 "$XPID" 2>/dev/null; do sleep 1; done
kill "$XPID" 2>/dev/null
sleep 1
kill -9 "$XPID" 2>/dev/null
rm -f "$FLAG" "$CFG"
echo "core stopped" >&3
# The app has read the last lines by then
( sleep 60; rm -rf "$LOGDIR" ) >/dev/null 2>&1 3>&- &
"#;

pub(super) fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// A folder name under /tmp nobody can guess ahead of the password prompt
pub(super) fn fresh_log_dir() -> Result<PathBuf> {
    use std::io::Read;
    let mut random = [0u8; 16];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
    let name: String = random.iter().map(|b| format!("{b:02x}")).collect();
    Ok(PathBuf::from("/tmp").join(format!("umbra-tun-{name}")))
}

/// What the runner is started with, after `sh -c RUNNER`: its name, then $1 … $7
fn runner_args(flag: &Path, cfg: &Path, log_dir: &Path, xray: &Path, assets: &Path, app_pid: u32, app_uid: u32) -> Vec<String> {
    let mut args = vec!["umbra-runner".to_string()];
    args.extend([flag, cfg, log_dir, xray, assets].iter().map(|p| p.to_string_lossy().into_owned()));
    args.extend([app_pid.to_string(), app_uid.to_string()]);
    args
}

/// macOS: the AppleScript that runs the runner as root, in the background, after the system's
/// own password prompt. Inside an AppleScript string only `\`, `"` and line ends need escaping.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn apple_script(args: &[String]) -> String {
    let quoted: Vec<String> = args.iter().map(|a| sh_quote(a)).collect();
    let shell = format!("/bin/sh -c {} {} >/dev/null 2>&1 &", sh_quote(RUNNER), quoted.join(" "));
    format!(
        "do shell script \"{}\" with administrator privileges with prompt \"Umbra needs your permission to protect every app on this Mac.\"",
        shell.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n")
    )
}

pub fn spawn(xray: &Path, assets: &Path, config: &str, dir: &Path) -> Result<ElevatedCore> {
    let flag = dir.join("tun.run");
    let cfg = dir.join("tun-config.json");
    let log_dir = fresh_log_dir()?;
    let log = log_dir.join("tun.log");

    write_private(&cfg, config.as_bytes())?;
    std::fs::write(&flag, b"1")?;
    let args = runner_args(&flag, &cfg, &log_dir, xray, assets, std::process::id(), unsafe { libc::getuid() });
    let give_up = |e: String| {
        let _ = std::fs::remove_file(&flag);
        let _ = std::fs::remove_file(&cfg);
        Error::msg(e)
    };

    #[cfg(target_os = "macos")]
    {
        let out = Command::new("/usr/bin/osascript")
            .args(["-e", &apple_script(&args)])
            .output()
            .map_err(|e| give_up(format!("osascript: {e}")))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(give_up(if err.contains("-128") {
                "Administrator permission was declined (admin rights needed for whole-device mode)".to_string()
            } else {
                format!("Couldn't get administrator permission: {}", err.trim())
            }));
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        // pkexec shows the desktop's polkit password dialog; the runner keeps going in the background
        Command::new("pkexec")
            .args(["/bin/sh", "-c", RUNNER])
            .args(&args)
            .spawn()
            .map_err(|e| give_up(format!("Couldn't get administrator permission (pkexec): {e}")))?;
    }

    Ok(ElevatedCore { flag, cfg, log })
}

impl ElevatedCore {
    pub fn is_running(&self) -> bool {
        if !self.flag.exists() {
            return false;
        }
        // The runner appends this line when Xray exits
        !std::fs::read_to_string(&self.log)
            .map(|s| s.contains("core stopped"))
            .unwrap_or(false)
    }

    pub fn tail(&self, n: usize) -> Vec<String> {
        std::fs::read_to_string(&self.log)
            .map(|s| {
                let lines: Vec<&str> = s.lines().collect();
                lines[lines.len().saturating_sub(n)..].iter().map(|l| l.to_string()).collect()
            })
            .unwrap_or_default()
    }

    pub fn stop(self) {
        let _ = std::fs::remove_file(&self.flag);
        // Never started (the password prompt was declined): the runner didn't remove it
        let _ = std::fs::remove_file(&self.cfg);
        // Give the runner a moment to tear the interface down
        for _ in 0..30 {
            if self.tail(1).iter().any(|l| l.contains("core stopped")) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
}

pub fn cleanup_stale(dir: &Path) {
    // tun-runner.sh and tun.log: left by versions that kept the script and the log here
    for name in ["tun.run", "tun-config.json", "tun-runner.sh", "tun.log"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

fn write_private(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::remove_file(path);
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.write_all(data)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::time::{Duration, Instant};

    /// The user the log is handed to: this one, or (when the tests run as root, like the real
    /// runner) another one, to see the hand-over happen
    fn app_uid() -> u32 {
        if is_root() {
            65534
        } else {
            unsafe { libc::getuid() }
        }
    }

    struct Scratch(PathBuf);
    impl Scratch {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("umbra-test-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
        /// A stand-in for Xray: says which config it got, then runs until it's stopped
        fn fake_xray(&self) -> PathBuf {
            let path = self.0.join("xray it's");
            std::fs::write(&path, "#!/bin/sh\necho \"started with $3: $(cat \"$3\")\"\nexec sleep 60\n").unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn wait_for(what: &str, mut ok: impl FnMut() -> bool) {
        let until = Instant::now() + Duration::from_secs(10);
        while !ok() {
            assert!(Instant::now() < until, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// The runner's whole life, started by `start` the way the platform would (minus the password)
    fn lifecycle(tag: &str, start: impl FnOnce(&[String])) {
        let scratch = Scratch::new(tag);
        let (flag, cfg) = (scratch.0.join("tun.run"), scratch.0.join("tun-config.json"));
        let log_dir = fresh_log_dir().unwrap();
        let xray = scratch.fake_xray();
        write_private(&cfg, b"{\"the\": \"config\"}").unwrap();
        std::fs::write(&flag, b"1").unwrap();
        let core = ElevatedCore { flag: flag.clone(), cfg: cfg.clone(), log: log_dir.join("tun.log") };

        start(&runner_args(&flag, &cfg, &log_dir, &xray, &scratch.0, std::process::id(), app_uid()));
        wait_for("the core's first line", || core.tail(5).join("\n").contains("started with"));
        assert!(core.tail(5).join("\n").contains("{\"the\": \"config\"}"));
        assert!(core.is_running());
        // The log is a new file in a folder made for it, and only the app's user can read either
        let (file, dir) = (std::fs::symlink_metadata(&core.log).unwrap(), std::fs::symlink_metadata(&log_dir).unwrap());
        assert!(file.file_type().is_file() && dir.file_type().is_dir());
        assert_eq!((file.permissions().mode() & 0o777, dir.permissions().mode() & 0o777), (0o600, 0o700));
        assert_eq!((file.uid(), dir.uid()), (app_uid(), app_uid()));
        wait_for("the config to be removed", || !cfg.exists());

        core.stop();
        wait_for("the runner to finish", || std::fs::read_to_string(log_dir.join("tun.log")).is_ok_and(|s| s.contains("core stopped")));
        assert!(!flag.exists());
        let _ = std::fs::remove_dir_all(&log_dir);
    }

    #[test]
    fn the_runner_starts_and_stops_the_core_as_pkexec_would_start_it() {
        lifecycle("linux", |args| {
            Command::new("/bin/sh").args(["-c", RUNNER]).args(args).spawn().unwrap();
        });
    }

    /// What `do shell script` hands to /bin/sh once AppleScript has read the string
    fn shell_text_of(script: &str) -> String {
        let start = script.find('"').unwrap() + 1;
        let end = script.find("\" with administrator privileges").unwrap();
        let mut out = String::new();
        let mut chars = script[start..end].chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => match chars.next().unwrap() {
                    'n' => out.push('\n'),
                    other => out.push(other), // \\ and \"
                },
                '"' => panic!("an unescaped quote would end the AppleScript string early"),
                '\n' => panic!("a raw line end inside the AppleScript string"),
                other => out.push(other),
            }
        }
        out
    }

    #[test]
    fn the_runner_starts_and_stops_the_core_as_the_macos_prompt_would_start_it() {
        lifecycle("macos", |args| {
            let script = apple_script(args);
            assert!(script.ends_with("with prompt \"Umbra needs your permission to protect every app on this Mac.\""));
            assert!(Command::new("/bin/sh").args(["-c", &shell_text_of(&script)]).status().unwrap().success());
        });
    }

    #[test]
    fn the_runner_writes_nothing_when_its_folder_is_already_there() {
        let scratch = Scratch::new("planted");
        let (flag, cfg) = (scratch.0.join("tun.run"), scratch.0.join("tun-config.json"));
        std::fs::write(&flag, b"1").unwrap();
        std::fs::write(&cfg, b"{}").unwrap();
        let xray = scratch.fake_xray();

        // Someone got there first: a link where the runner's folder should go, pointing at a
        // folder with a file the runner would otherwise overwrite
        let victim = scratch.0.join("victim");
        std::fs::create_dir(&victim).unwrap();
        std::fs::write(victim.join("tun.log"), b"precious").unwrap();
        let planted = scratch.0.join("planted-link");
        std::os::unix::fs::symlink(&victim, &planted).unwrap();

        let args = runner_args(&flag, &cfg, &planted, &xray, &scratch.0, std::process::id(), app_uid());
        let status = Command::new("/bin/sh").args(["-c", RUNNER]).args(&args).stderr(std::process::Stdio::null()).status().unwrap();
        assert!(!status.success());
        assert_eq!(std::fs::read(victim.join("tun.log")).unwrap(), b"precious");
        assert!(cfg.exists(), "the core never started, so nothing else was touched");

        // And it doesn't start at all without a user to hand the log to
        let mut args = runner_args(&flag, &cfg, &scratch.0.join("never-made"), &xray, &scratch.0, std::process::id(), 0);
        *args.last_mut().unwrap() = "0 /etc/passwd".into();
        assert!(!Command::new("/bin/sh").args(["-c", RUNNER]).args(&args).status().unwrap().success());
        assert!(!scratch.0.join("never-made").exists());
    }

    #[test]
    fn nothing_from_older_versions_is_left_in_the_apps_folder() {
        let scratch = Scratch::new("stale");
        for name in ["tun.run", "tun-config.json", "tun-runner.sh", "tun.log"] {
            std::fs::write(scratch.0.join(name), b"x").unwrap();
        }
        cleanup_stale(&scratch.0);
        assert_eq!(std::fs::read_dir(&scratch.0).unwrap().count(), 0);
    }
}

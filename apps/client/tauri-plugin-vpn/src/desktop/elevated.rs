//! Runs Xray as root for "whole device" (TUN) mode on macOS and Linux.
//!
//! We ask the OS for the admin password once (osascript on macOS, pkexec /
//! polkit on Linux) and start a tiny root shell script that:
//!   * starts Xray with the config,
//!   * keeps it alive while a "run flag" file exists and the app is alive,
//!   * stops it as soon as the app deletes the flag (= disconnect) or quits/crashes.
//! That way disconnecting never needs a second password prompt.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::{Error, Result};

pub fn is_root() -> bool {
    unsafe { libc::geteuid() == 0 }
}

pub struct ElevatedCore {
    flag: PathBuf,
    log: PathBuf,
}

const RUNNER: &str = r#"#!/bin/sh
# umbra privileged runner – started by the umbra app, stops when the app says so.
FLAG="$1"; CFG="$2"; LOG="$3"; XRAY="$4"; ASSETS="$5"; APPPID="$6"
export XRAY_LOCATION_ASSET="$ASSETS"
: > "$LOG"; chmod 644 "$LOG"
"$XRAY" run -c "$CFG" >>"$LOG" 2>&1 &
XPID=$!
( sleep 4; rm -f "$CFG" ) &
while [ -f "$FLAG" ] && kill -0 "$APPPID" 2>/dev/null && kill -0 "$XPID" 2>/dev/null; do sleep 1; done
kill "$XPID" 2>/dev/null
sleep 1
kill -9 "$XPID" 2>/dev/null
rm -f "$FLAG" "$CFG"
echo "core stopped" >> "$LOG"
"#;

fn sh_quote(p: &Path) -> String {
    format!("'{}'", p.to_string_lossy().replace('\'', r"'\''"))
}

pub fn spawn(xray: &Path, assets: &Path, config: &str, dir: &Path) -> Result<ElevatedCore> {
    let flag = dir.join("tun.run");
    let cfg = dir.join("tun-config.json");
    let log = dir.join("tun.log");
    let script = dir.join("tun-runner.sh");

    write_private(&cfg, config.as_bytes())?;
    std::fs::write(&script, RUNNER)?;
    std::fs::write(&flag, b"1")?;
    let _ = std::fs::remove_file(&log);

    let args = [
        sh_quote(&script),
        sh_quote(&flag),
        sh_quote(&cfg),
        sh_quote(&log),
        sh_quote(xray),
        sh_quote(assets),
        std::process::id().to_string(),
    ]
    .join(" ");

    #[cfg(target_os = "macos")]
    {
        let shell = format!("/bin/sh {args} >/dev/null 2>&1 &");
        let apple = format!(
            "do shell script \"{}\" with administrator privileges with prompt \"Umbra needs your permission to protect every app on this Mac.\"",
            shell.replace('\\', "\\\\").replace('"', "\\\"")
        );
        let out = Command::new("/usr/bin/osascript")
            .args(["-e", &apple])
            .output()
            .map_err(|e| Error::msg(format!("osascript: {e}")))?;
        if !out.status.success() {
            let _ = std::fs::remove_file(&flag);
            let _ = std::fs::remove_file(&cfg);
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(Error::msg(if err.contains("-128") {
                "Administrator permission was declined (admin rights needed for whole-device mode)".to_string()
            } else {
                format!("Couldn't get administrator permission: {}", err.trim())
            }));
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        // pkexec shows the desktop's polkit password dialog; the runner keeps going in the background
        let mut cmd = Command::new("pkexec");
        cmd.arg("/bin/sh").arg(&script);
        for a in [&flag, &cfg, &log, &xray.to_path_buf(), &assets.to_path_buf()] {
            cmd.arg(a);
        }
        cmd.arg(std::process::id().to_string());
        let _ = args;
        cmd.spawn().map_err(|e| {
            let _ = std::fs::remove_file(&flag);
            let _ = std::fs::remove_file(&cfg);
            Error::msg(format!("Couldn't get administrator permission (pkexec): {e}"))
        })?;
    }

    Ok(ElevatedCore { flag, log })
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
    let _ = std::fs::remove_file(dir.join("tun.run"));
    let _ = std::fs::remove_file(dir.join("tun-config.json"));
}

fn write_private(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::remove_file(path);
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.write_all(data)?;
    Ok(())
}

//! Whole-device mode on macOS. One system approval for the lifetime of the app.
//! No installed daemon, saved password, sudo rule or command interpreter on the
//! control channel. The helper accepts only checked TUN configs from the exact
//! process that requested approval. Closing the socket also stops the tunnel.
use std::io::{self, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::{elevated, guard};
use crate::{Error, Result, TunnelMode};

const HELPER: &str = "--umbra-tun-session";
const MAX_CONFIG: usize = 4 << 20;
const WAIT: Duration = Duration::from_secs(8);

// Snapshot the approved executables and data once. Don't re-open writable app
// files as root on subsequent connects or after an in-place update. No VPN
// credentials in process arguments or files. The temporary directory is root-only.
const PREPARE: &str = r#"set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
dir=$(/usr/bin/mktemp -d /private/tmp/umbra-session.XXXXXXXXXXXX)
trap '/bin/rm -rf "$dir"' EXIT
cd "$dir"
/bin/cat "$1" > helper
/bin/cat "$2" > xray
/bin/cat "$3/geoip.dat" > geoip.dat
/bin/cat "$3/geosite.dat" > geosite.dat
printf '%s\n' "$4" | /usr/bin/shasum -a 256 -c - >/dev/null
/bin/chmod 700 helper xray
"$dir/helper" --umbra-tun-session "$5" "$6" "$7"
"#;

fn snapshot_manifest(app: &Path, xray: &Path, assets: &Path) -> Result<String> {
    let mut manifest = String::new();
    for (name, file) in [
        ("helper", app.to_owned()),
        ("xray", xray.to_owned()),
        ("geoip.dat", assets.join("geoip.dat")),
        ("geosite.dat", assets.join("geosite.dat")),
    ] {
        let out = Command::new("/usr/bin/shasum")
            .args(["-a", "256"])
            .stdin(std::fs::File::open(file)?)
            .output()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let hash = text.split_whitespace().next().unwrap_or("");
        if !out.status.success() || hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(Error::msg("Could not verify the Umbra session files"));
        }
        manifest.push_str(&format!("{hash}  {name}\n"));
    }
    manifest.pop(); // printf supplies the final newline for shasum
    Ok(manifest)
}

fn approval(args: &[String]) -> String {
    let args = args.iter().map(|s| elevated::sh_quote(s)).collect::<Vec<_>>().join(" ");
    let shell = format!(
        "/usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/sh -c {} umbra {args}",
        elevated::sh_quote(PREPARE)
    );
    format!(
        "do shell script \"{}\" with administrator privileges with prompt \"Allow Umbra to manage the whole-device VPN until you quit Umbra?\"",
        shell.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\r', "\\r")
    )
}

#[cfg(target_os = "macos")]
fn peer(s: &UnixStream) -> io::Result<(u32, i32)> {
    use std::os::fd::AsRawFd;
    let (mut uid, mut gid, mut pid) = (0, 0, 0i32);
    let mut size = std::mem::size_of::<i32>() as libc::socklen_t;
    let fd = s.as_raw_fd();
    unsafe {
        if libc::getpeereid(fd, &mut uid, &mut gid) != 0
            || libc::getsockopt(
                fd,
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                (&mut pid as *mut i32).cast(),
                &mut size,
            ) != 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok((uid, pid))
}

pub struct Session(UnixStream);

impl Session {
    #[cfg(target_os = "macos")]
    pub fn authorize(xray: &Path, assets: &Path) -> Result<Self> {
        let app = std::env::current_exe()?;
        let path = elevated::fresh_log_dir()?.with_extension("sock");
        let listener = UnixListener::bind(&path)?;
        struct SocketPath(std::path::PathBuf);
        impl Drop for SocketPath {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(&self.0);
            }
        }
        let _cleanup = SocketPath(path.clone());
        listener.set_nonblocking(true)?;
        let args = [
            app.to_string_lossy().into_owned(),
            xray.to_string_lossy().into_owned(),
            assets.to_string_lossy().into_owned(),
            snapshot_manifest(&app, xray, assets)?,
            path.to_string_lossy().into_owned(),
            unsafe { libc::getuid() }.to_string(),
            std::process::id().to_string(),
        ];
        let mut prompt = Command::new("/usr/bin/osascript")
            .args(["-e", &approval(&args)])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        let deadline = Instant::now() + Duration::from_secs(90);
        loop {
            if let Some(_status) = prompt.try_wait()? {
                let out = prompt.wait_with_output()?;
                return Err(Error::msg(if String::from_utf8_lossy(&out.stderr).contains("-128") {
                    "Administrator permission was declined"
                } else {
                    "Couldn't start the Mac VPN session. Turn off session approval in Settings to use the original prompt."
                }));
            }
            if Instant::now() >= deadline {
                let _ = prompt.kill();
                let _ = prompt.wait();
                return Err(Error::msg("Timed out waiting for Mac VPN approval"));
            }
            match listener.accept() {
                Ok((s, _)) if matches!(peer(&s), Ok((0, _))) => {
                    std::thread::spawn(move || {
                        let _ = prompt.wait_with_output();
                    });
                    return Self::handshake(s).map_err(|e| {
                        log::warn!("Mac VPN helper handshake failed: {e}");
                        Error::msg("Mac VPN helper didn't respond. Turn off Approve once per session in Settings and reconnect.")
                    });
                }
                Ok(_) => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(50)),
                Err(e) => return Err(e.into()),
            }
        }
    }

    fn handshake(s: UnixStream) -> Result<Self> {
        // Darwin inherits O_NONBLOCK from the listener. Only accept() should
        // poll. The session must wait for each reply, bounded by WAIT.
        s.set_nonblocking(false)?;
        s.set_read_timeout(Some(WAIT))?;
        s.set_write_timeout(Some(WAIT))?;
        let mut session = Self(s);
        session.running()?;
        Ok(session)
    }

    fn request(&mut self, command: u8, data: &[u8]) -> Result<bool> {
        if data.len() > MAX_CONFIG {
            return Err(Error::msg("VPN config too large"));
        }
        self.0.write_all(&[command])?;
        if command == b'C' {
            self.0.write_all(&(data.len() as u32).to_be_bytes())?;
            self.0.write_all(data)?;
        }
        let mut reply = [0];
        self.0.read_exact(&mut reply)?;
        match reply[0] {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(Error::msg("Mac VPN session refused the request")),
        }
    }

    pub fn running(&mut self) -> Result<bool> {
        self.request(b'?', &[])
    }
    pub fn stop(&mut self) -> Result<()> {
        self.request(b'S', &[]).map(|_| ())
    }
    pub fn start(&mut self, config: &str) -> Result<()> {
        if !self.request(b'C', config.as_bytes())? {
            return Err(Error::msg("The Mac VPN core stopped"));
        }
        Ok(())
    }
}

#[derive(Default)]
struct Tunnel(Option<Child>);

impl Drop for Tunnel {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            if let Ok(None) = child.try_wait() {
                unsafe {
                    libc::kill(child.id() as i32, libc::SIGTERM);
                }
                for _ in 0..40 {
                    if let Ok(Some(_)) = child.try_wait() {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                let _ = child.kill();
            }
            let _ = child.wait();
        }
    }
}

// The session is only for the app's two-inbound whole-device config.
// Don't grant the session access to unrelated core facilities or scripts.
pub(super) fn checked_tunnel(raw: &str) -> Result<String> {
    let checked = guard::checked_config(raw, TunnelMode::Tun).map_err(Error::msg)?;
    let v: serde_json::Value = serde_json::from_str(&checked)?;
    let sections = [
        "log",
        "dns",
        "inbounds",
        "outbounds",
        "routing",
        "stats",
        "policy",
        "metrics",
        "observatory",
        "umbraAdaptive",
        "umbraBond",
        "umbraPriority",
    ];
    if !v
        .as_object()
        .is_some_and(|o| o.keys().all(|k| sections.contains(&k.as_str())))
        || v["routing"].get("rules").and_then(|a| a.as_array()).is_none()
        || !v["routing"].as_object().is_some_and(|o| {
            o.keys()
                .all(|k| matches!(k.as_str(), "rules" | "domainStrategy" | "balancers"))
        })
        || v["inbounds"].as_array().map(Vec::len) != Some(2)
        || v["inbounds"][0]["protocol"] != "tun"
        || v["inbounds"][1]["protocol"] != "socks"
        || v["inbounds"][1]["listen"] != "127.0.0.1"
        || !v["outbounds"].as_array().is_some_and(|entries| {
            !entries.is_empty()
                && entries.iter().all(|o| {
                    matches!(
                        o["protocol"].as_str(),
                        Some(
                            "vless" | "vmess" | "hysteria" | "trojan" | "shadowsocks" | "freedom" | "blackhole" | "dns"
                        )
                    )
                })
        })
    {
        return Err(Error::msg("Unsupported whole-device configuration"));
    }
    Ok(checked)
}

fn serve(mut s: UnixStream, dir: &Path) -> Result<()> {
    let mut tunnel = Tunnel::default();
    let mut command = [0];
    while s.read(&mut command)? == 1 {
        match command[0] {
            b'?' => {}
            b'S' => tunnel = Tunnel::default(),
            b'C' => {
                s.set_read_timeout(Some(WAIT))?;
                let mut len = [0; 4];
                s.read_exact(&mut len)?;
                let n = u32::from_be_bytes(len) as usize;
                if n == 0 || n > MAX_CONFIG {
                    return Err(Error::msg("Invalid VPN config length"));
                }
                let mut raw = vec![0; n];
                s.read_exact(&mut raw)?;
                s.set_read_timeout(None)?;
                let raw = std::str::from_utf8(&raw).map_err(|_| Error::msg("Invalid VPN config"))?;
                let config = checked_tunnel(raw)?;
                if tunnel.0.is_some() {
                    return Err(Error::msg("Stop the old tunnel first"));
                }
                let child = Command::new(dir.join("xray"))
                    .args(["run", "-c", "stdin:"])
                    .env_clear()
                    .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
                    .env("XRAY_LOCATION_ASSET", dir)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()?;
                tunnel.0 = Some(child);
                let mut input = tunnel.0.as_mut().unwrap().stdin.take().unwrap();
                input.write_all(config.as_bytes())?;
            }
            _ => return Err(Error::msg("Unknown session request")),
        }
        if let Some(child) = tunnel.0.as_mut() {
            if child.try_wait()?.is_some() {
                tunnel.0 = None;
            }
        }
        s.write_all(&[u8::from(tunnel.0.is_some())])?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn run_if_requested() {
    let args: Vec<_> = std::env::args_os().collect();
    if !args.get(1).is_some_and(|a| a == HELPER) {
        return;
    }
    let serve_parent = || -> Result<()> {
        if args.len() != 5 || !elevated::is_root() {
            return Err(Error::msg("Invalid VPN session"));
        }
        let mut s = UnixStream::connect(&args[2])?;
        // Wait for the app to accept the connection before reading the peer PID.
        s.set_read_timeout(Some(WAIT))?;
        let mut hello = [0];
        s.read_exact(&mut hello)?;
        if hello != [b'?'] {
            return Err(Error::msg("Invalid VPN handshake"));
        }
        let (uid, pid) = peer(&s)?;
        if uid == 0 || pid <= 1 || args[3] != uid.to_string().as_str() || args[4] != pid.to_string().as_str() {
            return Err(Error::msg("Wrong VPN session owner"));
        }
        let dir = std::env::current_dir()?;
        use std::os::unix::fs::MetadataExt;
        let meta = dir.metadata()?;
        if meta.uid() != 0 || meta.mode() & 0o077 != 0 || std::env::current_exe()? != dir.join("helper") {
            return Err(Error::msg("Invalid VPN session directory"));
        }
        s.set_read_timeout(None)?;
        s.write_all(&[0])?;
        serve(s, &dir)
    };
    std::process::exit(if serve_parent().is_ok() { 0 } else { 1 });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fixture() -> String {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("fixtures/built-configs.json")).unwrap();
        let mut config = None;
        for entry in cases {
            if entry["mode"] == "tun" {
                let raw = entry["config"].to_string();
                assert!(checked_tunnel(&raw).is_ok());
                config = Some(raw);
            }
        }
        config.unwrap()
    }

    #[test]
    fn checks_the_config_on_the_privileged_side() {
        let mut v: serde_json::Value = serde_json::from_str(&fixture()).unwrap();
        v["routing"]["script"] = serde_json::json!("unsupported");
        assert!(checked_tunnel(&v.to_string()).is_err());
        assert!(checked_tunnel("{}").is_err());
        let (app, server) = UnixStream::pair().unwrap();
        let helper = std::thread::spawn(move || serve(server, Path::new("/")));
        assert!(Session(app).start(r#"{"api": {}}"#).is_err());
        assert!(helper.join().unwrap().is_err());
    }

    #[test]
    fn handshake_waits_for_a_delayed_helper_on_an_inherited_nonblocking_socket() {
        let path = elevated::fresh_log_dir().unwrap();
        let listener = UnixListener::bind(&path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let mut helper = UnixStream::connect(&path).unwrap();
        let app = listener.accept().unwrap().0;
        std::fs::remove_file(path).unwrap();
        // Force Darwin's inherited listener flag when running on Linux too.
        app.set_nonblocking(true).unwrap();
        let worker = std::thread::spawn(move || {
            for reply in [0, 1, 0] {
                let mut cmd = [0];
                helper.read_exact(&mut cmd).unwrap();
                assert_eq!(cmd, [b'?']);
                std::thread::sleep(Duration::from_millis(30));
                helper.write_all(&[reply]).unwrap();
            }
        });
        let mut session = Session::handshake(app).unwrap();
        assert!(session.running().unwrap());
        assert!(!session.running().unwrap());
        worker.join().unwrap();
    }

    #[test]
    fn handshake_rejects_a_helper_that_closes_without_replying() {
        let (app, helper) = UnixStream::pair().unwrap();
        drop(helper);
        assert!(Session::handshake(app).is_err());
    }

    #[test]
    fn one_channel_for_two_connects_and_stop_on_app_exit() {
        let dir = elevated::fresh_log_dir().unwrap();
        std::fs::create_dir(&dir).unwrap();
        let xray = dir.join("xray");
        std::fs::write(&xray, "#!/bin/sh\ncat >/dev/null\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&xray, std::fs::Permissions::from_mode(0o700)).unwrap();
        let (app, server) = UnixStream::pair().unwrap();
        let copy = dir.clone();
        let helper = std::thread::spawn(move || serve(server, &copy));
        let mut session = Session(app);
        assert!(!session.running().unwrap());
        for i in 0..2 {
            session.start(&fixture()).unwrap();
            assert!(session.running().unwrap());
            if i == 0 {
                session.stop().unwrap();
                assert!(!session.running().unwrap());
            }
        }
        drop(session);
        helper.join().unwrap().unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unknown_commands_and_oversized_messages() {
        for bytes in [vec![b'X'], vec![b'C', 255, 255, 255, 255]] {
            let (mut client, server) = UnixStream::pair().unwrap();
            client.write_all(&bytes).unwrap();
            assert!(serve(server, Path::new("/")).is_err());
        }
    }

    #[test]
    fn bootstrap_verifies_snapshots_before_launch_and_cleans_up() {
        let dir = elevated::fresh_log_dir().unwrap();
        std::fs::create_dir(&dir).unwrap();
        let app = dir.join("Umbra's test app");
        let binary = dir.join("xray");
        std::fs::write(&app, "#!/bin/sh\necho \"$PWD\"\n").unwrap();
        std::fs::write(&binary, "original").unwrap();
        std::fs::write(dir.join("geoip.dat"), "test").unwrap();
        std::fs::write(dir.join("geosite.dat"), "test").unwrap();
        let args = [
            app.display().to_string(),
            binary.display().to_string(),
            dir.display().to_string(),
            snapshot_manifest(&app, &binary, &dir).unwrap(),
            "socket".into(),
            "uid".into(),
            "pid".into(),
        ];
        let script = approval(&args);
        assert!(script.contains("with administrator privileges"));
        let command = || {
            Command::new("/bin/sh")
                .arg("-c")
                .arg(PREPARE.replace("/private/tmp/", "/tmp/"))
                .arg("umbra")
                .args(&args)
                .output()
                .unwrap()
        };
        let ok = command();
        assert!(ok.status.success(), "{}", String::from_utf8_lossy(&ok.stderr));
        let snapshot = String::from_utf8(ok.stdout).unwrap();
        assert!(snapshot.contains("umbra-session."));
        assert!(!Path::new(snapshot.trim()).exists());
        std::fs::write(&binary, "changed while prompting").unwrap();
        let bad = command();
        assert!(!bad.status.success() && bad.stdout.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn peers_report_the_app_pid_after_handshake() {
        let path = elevated::fresh_log_dir().unwrap();
        let listener = UnixListener::bind(&path).unwrap();
        let mut client = UnixStream::connect(&path).unwrap();
        let mut accepted = listener.accept().unwrap().0;
        std::fs::remove_file(path).unwrap();
        accepted.write_all(b"?").unwrap();
        client.read_exact(&mut [0]).unwrap();
        for end in [&client, &accepted] {
            assert_eq!(
                peer(end).unwrap(),
                (unsafe { libc::getuid() }, std::process::id() as i32)
            );
        }
    }
}

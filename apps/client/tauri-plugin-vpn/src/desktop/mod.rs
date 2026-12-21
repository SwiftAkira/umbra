//! Desktop engine: runs the bundled Xray-core binary.
//!
//! * "proxy" mode – Xray listens on local SOCKS/HTTP ports and we point the OS
//!   system proxy at them. No admin rights needed.
//! * "tun" mode – Xray creates a TUN interface and routes the whole machine
//!   through it. Needs admin: on Windows the app must run elevated, on macOS
//!   and Linux we start Xray through the OS password prompt (see `elevated`).

mod guard;
mod sysproxy;
#[cfg(unix)]
mod elevated;
#[cfg(target_os = "macos")]
pub mod mac_session;

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Manager, Runtime};
use tokio::sync::{Mutex, OnceCell};

use crate::models::*;
use crate::{Error, Result};

const MAX_LOG_LINES: usize = 400;
const READY_TIMEOUT: Duration = Duration::from_secs(12);
/// The most of a response's body the app reads (the rest is never downloaded)
const MAX_BODY: usize = 1 << 20;
const MAX_REDIRECTS: usize = 5;

pub fn init<R: Runtime, C: DeserializeOwned>(app: &AppHandle<R>, _api: PluginApi<R, C>) -> crate::Result<Vpn<R>> {
    let vpn = Vpn {
        app: app.clone(),
        inner: Arc::new(Mutex::new(Inner::default())),
        logs: Arc::new(StdMutex::new(VecDeque::new())),
        core_version: OnceCell::new(),
        probe: StdMutex::new(None),
    };
    vpn.recover_after_crash();
    Ok(vpn)
}

enum Core {
    Child(Child),
    #[cfg(unix)]
    Elevated(elevated::ElevatedCore),
    #[cfg(target_os = "macos")]
    MacSession,
}

#[derive(Default)]
struct Inner {
    status: Status,
    core: Option<Core>,
    opts: Option<ConnectOptions>,
    proxy_set: bool,
    #[cfg(target_os = "macos")]
    session: Option<mac_session::Session>,
}

pub struct Vpn<R: Runtime> {
    app: AppHandle<R>,
    inner: Arc<Mutex<Inner>>,
    logs: Arc<StdMutex<VecDeque<String>>>,
    core_version: OnceCell<Option<String>>,
    /// The latency probe's client for this connection (keyed by SOCKS port), so probes reuse a
    /// warm connection through the tunnel instead of timing a fresh dial + handshakes each time.
    probe: StdMutex<Option<(u16, reqwest::Client)>>,
}

impl<R: Runtime> Vpn<R> {
    /* -------------------------------------------------------------- */
    /* paths                                                          */
    /* -------------------------------------------------------------- */

    /// Tauri places `externalBin` sidecars next to the main executable.
    fn xray_path(&self) -> Result<PathBuf> {
        let exe = std::env::current_exe()?;
        let dir = exe.parent().ok_or_else(|| Error::msg("core not found: no exe dir"))?;
        let name = if cfg!(windows) { "xray.exe" } else { "xray" };
        let p = dir.join(name);
        if p.exists() {
            Ok(p)
        } else {
            Err(Error::msg(format!(
                "core not found at {} – run `pnpm fetch-core` before building",
                p.display()
            )))
        }
    }

    /// geoip.dat / geosite.dat (bundled resources)
    fn asset_dir(&self) -> PathBuf {
        if let Ok(res) = self.app.path().resource_dir() {
            let core = res.join("core");
            if core.join("geosite.dat").exists() {
                return core;
            }
            if res.join("geosite.dat").exists() {
                return res;
            }
        }
        self.xray_path()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_default()
    }

    fn state_dir(&self) -> PathBuf {
        let dir = self
            .app
            .path()
            .app_local_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir().join("umbra"))
            .join("core");
        let _ = std::fs::create_dir_all(&dir);
        // The core's log and (briefly, in whole-device mode) its config sit here: this user only
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
        }
        dir
    }

    fn proxy_marker(&self) -> PathBuf {
        self.state_dir().join("system-proxy.active")
    }

    fn pid_file(&self) -> PathBuf {
        self.state_dir().join("xray.pid")
    }

    /* -------------------------------------------------------------- */
    /* crash recovery                                                 */
    /* -------------------------------------------------------------- */

    /// If the app died while connected, undo the system proxy (otherwise the
    /// user would have no internet) and stop the orphaned core.
    fn recover_after_crash(&self) {
        if self.proxy_marker().exists() {
            log::warn!("previous session left the system proxy on – clearing it");
            let _ = sysproxy::unset();
            let _ = std::fs::remove_file(self.proxy_marker());
        }
        if let Ok(pid) = std::fs::read_to_string(self.pid_file()) {
            if let Ok(pid) = pid.trim().parse::<u32>() {
                kill_pid(pid);
            }
            let _ = std::fs::remove_file(self.pid_file());
        }
        #[cfg(unix)]
        elevated::cleanup_stale(&self.state_dir());
    }

    /* -------------------------------------------------------------- */
    /* logging                                                        */
    /* -------------------------------------------------------------- */

    fn push_log(logs: &StdMutex<VecDeque<String>>, line: String) {
        if let Ok(mut l) = logs.lock() {
            if l.len() >= MAX_LOG_LINES {
                l.pop_front();
            }
            l.push_back(line);
        }
    }

    fn last_error_line(&self) -> Option<String> {
        let logs = self.logs.lock().ok()?;
        logs.iter()
            .rev()
            .find(|l| l.contains("Failed") || l.contains("failed") || l.contains("[Error]") || l.contains("panic"))
            .or_else(|| logs.back())
            .map(|l| l.trim().to_string())
    }

    /* -------------------------------------------------------------- */
    /* public API                                                     */
    /* -------------------------------------------------------------- */

    pub async fn capabilities(&self) -> Result<Capabilities> {
        let version = self
            .core_version
            .get_or_init(|| async {
                let path = self.xray_path().ok()?;
                let mut cmd = Command::new(path);
                cmd.arg("version");
                hide_window(&mut cmd);
                let out = cmd.output().ok()?;
                let first = String::from_utf8_lossy(&out.stdout).lines().next()?.to_string();
                first.split_whitespace().nth(1).map(str::to_string)
            })
            .await
            .clone();
        Ok(Capabilities {
            platform: match std::env::consts::OS {
                "macos" => "macos",
                "windows" => "windows",
                _ => "linux",
            }
            .into(),
            mobile: false,
            modes: vec![TunnelMode::Proxy, TunnelMode::Tun],
            core_version: version,
            native_recovery: false,
        })
    }

    pub async fn connect(&self, opts: ConnectOptions) -> Result<()> {
        let mut inner = self.inner.lock().await;
        // Refuse bad input or unattended elevation before touching a working tunnel.
        let config = guard::checked_config(&opts.config, opts.mode).map_err(Error::msg)?;
        #[cfg(target_os = "macos")]
        if opts.mode == TunnelMode::Tun && opts.mac_session {
            mac_session::checked_tunnel(&config)?;
        }
        #[cfg(target_os = "macos")]
        if opts.recovery && opts.mode == TunnelMode::Tun && (!opts.mac_session || inner.session.is_none()) {
            return Err(Error::msg("Reconnect manually to authorize whole-device mode"));
        }
        self.stop_locked(&mut inner);
        #[cfg(target_os = "macos")]
        if !opts.mac_session || opts.mode != TunnelMode::Tun {
            inner.session = None;
        }
        if let Ok(mut l) = self.logs.lock() {
            l.clear();
        }
        inner.status = Status { state: State::Connecting, error: None, since: None };

        match self.start_locked(&mut inner, &opts, &config).await {
            Ok(()) => {
                inner.status = Status { state: State::Connected, error: None, since: Some(now_ms()) };
                inner.opts = Some(opts);
                Ok(())
            }
            Err(e) => {
                self.stop_locked(&mut inner);
                let msg = e.to_string();
                inner.status = Status { state: State::Error, error: Some(msg.clone()), since: None };
                Err(Error::msg(msg))
            }
        }
    }

    async fn start_locked(&self, inner: &mut Inner, opts: &ConnectOptions, config: &str) -> Result<()> {
        let xray = self.xray_path()?;
        let assets = self.asset_dir();

        let core = match opts.mode {
            TunnelMode::Proxy => Core::Child(self.spawn_child(&xray, &assets, config)?),
            #[cfg(target_os = "macos")]
            TunnelMode::Tun if opts.mac_session && !elevated::is_root() => {
                if inner.session.is_none() {
                    if opts.recovery { return Err(Error::msg("Reconnect manually to authorize whole-device mode")); }
                    inner.session = Some(mac_session::Session::authorize(&xray, &assets)?);
                }
                if let Err(e) = inner.session.as_mut().unwrap().start(config) {
                    inner.session = None;
                    return Err(Error::msg(format!("Mac VPN session ended. Connect again to approve a new session. {e}")));
                }
                Core::MacSession
            }
            TunnelMode::Tun => self.spawn_tun(&xray, &assets, config)?,
        };
        inner.core = Some(core);

        // Ready = the local SOCKS port answers (present in every desktop config)
        self.wait_ready(inner, opts.socks_port).await?;

        if opts.mode == TunnelMode::Proxy {
            let _ = std::fs::write(self.proxy_marker(), b"1");
            sysproxy::set(opts.http_port, opts.socks_port)
                .map_err(|e| Error::msg(format!("Couldn't set the system proxy: {e}")))?;
            inner.proxy_set = true;
        }
        Ok(())
    }

    fn spawn_child(&self, xray: &Path, assets: &Path, config: &str) -> Result<Child> {
        let mut cmd = Command::new(xray);
        // Config comes in through stdin so secrets never touch the disk
        cmd.args(["run", "-c", "stdin:"])
            .env("XRAY_LOCATION_ASSET", assets)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = xray.parent() {
            cmd.current_dir(dir);
        }
        hide_window(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| Error::msg(format!("Couldn't start the VPN core: {e}")))?;
        {
            let mut stdin = child.stdin.take().ok_or_else(|| Error::msg("no stdin"))?;
            stdin.write_all(config.as_bytes())?;
        } // dropping stdin closes it so Xray starts
        for pipe in [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
            child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
        ]
        .into_iter()
        .flatten()
        {
            let logs = self.logs.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(pipe).lines().map_while(std::result::Result::ok) {
                    Self::push_log(&logs, line);
                }
            });
        }
        let _ = std::fs::write(self.pid_file(), child.id().to_string());
        Ok(child)
    }

    fn spawn_tun(&self, xray: &Path, assets: &Path, config: &str) -> Result<Core> {
        #[cfg(windows)]
        {
            if !is_elevated() {
                return Err(Error::msg(
                    "Whole-device mode needs administrator rights. Right-click umbra → Run as administrator, or switch to \"Apps & browsers\" in Settings.",
                ));
            }
            Ok(Core::Child(self.spawn_child(xray, assets, config)?))
        }
        #[cfg(unix)]
        {
            if elevated::is_root() {
                return Ok(Core::Child(self.spawn_child(xray, assets, config)?));
            }
            Self::push_log(&self.logs, "Asking for administrator permission to create the VPN interface…".into());
            Ok(Core::Elevated(elevated::spawn(xray, assets, config, &self.state_dir())?))
        }
    }

    async fn wait_ready(&self, inner: &mut Inner, port: u16) -> Result<()> {
        let started = Instant::now();
        // The OS password prompt can take a while – give elevated starts more time
        let timeout = match inner.core {
            #[cfg(unix)]
            Some(Core::Elevated(_)) => Duration::from_secs(90),
            _ => READY_TIMEOUT,
        };
        loop {
            if let Some(exit) = self.core_exited(inner) {
                let detail = self.last_error_line().unwrap_or(exit);
                return Err(Error::msg(format!("The VPN core stopped: {detail}")));
            }
            let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
            if tokio::time::timeout(Duration::from_millis(300), tokio::net::TcpStream::connect(addr))
                .await
                .map(|r| r.is_ok())
                .unwrap_or(false)
            {
                return Ok(());
            }
            if started.elapsed() > timeout {
                return Err(Error::msg("The VPN core didn't start in time (timed out)"));
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }

    /// Some(reason) if the core process is gone
    fn core_exited(&self, inner: &mut Inner) -> Option<String> {
        match inner.core.as_mut()? {
            Core::Child(child) => match child.try_wait() {
                Ok(Some(status)) => Some(format!("exited ({status})")),
                Ok(None) => None,
                Err(e) => Some(e.to_string()),
            },
            #[cfg(target_os = "macos")]
            Core::MacSession => match inner.session.as_mut().ok_or_else(|| Error::msg("Missing session")).and_then(|s| s.running()) {
                Ok(true) => None,
                Ok(false) => Some("The Mac VPN core exited".into()),
                Err(e) => {
                    inner.session = None;
                    Some(format!("Mac VPN session ended: {e}"))
                }
            },
            #[cfg(unix)]
            Core::Elevated(core) => {
                if let Some(line) = core.tail(5).into_iter().last() {
                    Self::push_log(&self.logs, line);
                }
                if core.is_running() {
                    None
                } else {
                    Some(core.tail(3).join(" ").trim().to_string()).filter(|s| !s.is_empty()).or(Some("exited".into()))
                }
            }
        }
    }

    fn stop_locked(&self, inner: &mut Inner) {
        if inner.proxy_set {
            if let Err(e) = sysproxy::unset() {
                log::error!("failed to clear system proxy: {e}");
            }
            inner.proxy_set = false;
        }
        let _ = std::fs::remove_file(self.proxy_marker());
        match inner.core.take() {
            Some(Core::Child(mut child)) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            #[cfg(unix)]
            Some(Core::Elevated(core)) => core.stop(),
            #[cfg(target_os = "macos")]
            Some(Core::MacSession) => {
                if inner.session.as_mut().is_some_and(|s| s.stop().is_err()) {
                    inner.session = None;
                }
            }
            None => {}
        }
        let _ = std::fs::remove_file(self.pid_file());
        inner.opts = None;
        self.reset_probe();
    }

    fn reset_probe(&self) {
        *self.probe.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    pub async fn disconnect(&self) -> Result<()> {
        let mut inner = self.inner.lock().await;
        inner.status.state = State::Disconnecting;
        self.stop_locked(&mut inner);
        inner.status = Status::default();
        Ok(())
    }

    /// Called when the app quits.
    pub fn shutdown_blocking(&self) {
        tauri::async_runtime::block_on(async {
            let mut inner = self.inner.lock().await;
            self.stop_locked(&mut inner);
            #[cfg(target_os = "macos")]
            { inner.session = None; }
            inner.status = Status::default();
        });
    }

    pub async fn status(&self) -> Result<Status> {
        let mut inner = self.inner.lock().await;
        if inner.status.state == State::Connected {
            if let Some(reason) = self.core_exited(&mut inner) {
                let detail = self.last_error_line().unwrap_or(reason);
                self.stop_locked(&mut inner);
                inner.status = Status {
                    state: State::Error,
                    error: Some(format!("The VPN core stopped: {detail}")),
                    since: None,
                };
            }
        }
        Ok(inner.status.clone())
    }

    fn ports(&self) -> Option<(u16, u16)> {
        let inner = self.inner.try_lock().ok()?;
        let o = inner.opts.as_ref()?;
        Some((o.socks_port, o.metrics_port))
    }

    pub async fn metrics(&self) -> Result<Option<String>> {
        let Some((_, metrics_port)) = self.ports() else { return Ok(None) };
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .map_err(|e| Error::msg(e.to_string()))?;
        let url = format!("http://127.0.0.1:{metrics_port}/debug/vars");
        let Ok(resp) = client.get(url).send().await else { return Ok(None) };
        let Ok(bytes) = resp.bytes().await else { return Ok(None) };
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) else { return Ok(None) };
        // /debug/vars also contains memstats/cmdline – only pass on what the UI uses
        let slim = serde_json::json!({
            "stats": v.get("stats").cloned().unwrap_or_default(),
            "observatory": v.get("observatory").cloned().unwrap_or_default(),
        });
        Ok(Some(slim.to_string()))
    }

    fn client(&self, timeout_ms: u64, direct: bool) -> Result<reqwest::Client> {
        self.client_with(timeout_ms, direct, true)
    }

    /// `follow`: whether to follow redirects (a few, and never from https down to http)
    fn client_with(&self, timeout_ms: u64, direct: bool, follow: bool) -> Result<reqwest::Client> {
        let mut b = reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms.clamp(500, 60_000)))
            .redirect(if follow { careful_redirects() } else { reqwest::redirect::Policy::none() })
            .user_agent("umbra");
        if direct {
            b = b.no_proxy();
        } else {
            let (socks, _) = self.ports().ok_or_else(|| Error::msg("Not connected"))?;
            let proxy = reqwest::Proxy::all(format!("socks5h://127.0.0.1:{socks}")).map_err(|e| Error::msg(e.to_string()))?;
            b = b.proxy(proxy);
        }
        b.build().map_err(|e| Error::msg(e.to_string()))
    }

    /// One request's round trip through the tunnel, on a kept connection. A fresh client per
    /// probe also timed the SOCKS dial, the tunnel and TLS handshakes every 15 s.
    pub async fn measure_delay(&self, o: UrlOptions) -> Result<DelayResult> {
        if o.fresh { self.reset_probe(); }
        const FAILED: DelayResult = DelayResult { delay_ms: -1 };
        let Some((socks, _)) = self.ports() else { return Ok(FAILED) };
        let deadline = Instant::now() + Duration::from_millis(o.timeout_ms.clamp(500, 60_000));
        let (client, cold) = {
            let mut p = self.probe.lock().unwrap_or_else(|e| e.into_inner());
            match p.as_ref() {
                Some((port, c)) if *port == socks => (c.clone(), false),
                _ => {
                    let Ok(c) = self.client(60_000, false) else { return Ok(FAILED) };
                    *p = Some((socks, c.clone()));
                    (c, true)
                }
            }
        };
        let Some(mut ms) = probe_once(&client, &o.url, deadline).await else {
            // The kept connection may be dead (network change, core restart): start fresh next time
            self.reset_probe();
            return Ok(FAILED);
        };
        if cold {
            // The first request also paid for the dial and handshakes; time one on the warm connection
            if let Some(warm) = probe_once(&client, &o.url, deadline).await {
                ms = warm;
            }
        }
        Ok(DelayResult { delay_ms: ms })
    }

    pub async fn http_get(&self, o: UrlOptions) -> Result<HttpResult> {
        let url = web_url(&o.url)?;
        let client = self.client(o.timeout_ms, o.direct)?;
        let resp = client.get(url).send().await.map_err(|e| Error::msg(e.to_string()))?;
        let status = resp.status().as_u16();
        let body = read_capped(resp).await?;
        Ok(HttpResult { status, body })
    }

    pub async fn http_request(&self, o: HttpRequestOptions) -> Result<HttpResult> {
        let method = o.checked_method().ok_or_else(|| Error::msg("Method not allowed"))?;
        let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| Error::msg(e.to_string()))?;
        let url = web_url(&o.url)?;
        // Only a plain GET follows redirects: a request with a body (signing in sends the account
        // number) is never sent on to wherever a redirect points
        let follow = method == reqwest::Method::GET && o.body.is_none();
        let client = self.client_with(o.timeout_ms, o.direct, follow)?;
        let mut req = client.request(method, url);
        for (k, v) in &o.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        if let Some(body) = o.body {
            req = req.body(body);
        }
        let resp = req.send().await.map_err(|e| Error::msg(e.to_string()))?;
        let status = resp.status().as_u16();
        let body = read_capped(resp).await?;
        Ok(HttpResult { status, body })
    }

    /// Opens a web page in the default browser (no shell involved: the URL is one argument)
    pub async fn open_url(&self, o: OpenUrlOptions) -> Result<()> {
        #[cfg(target_os = "macos")]
        let mut cmd = std::process::Command::new("open");
        #[cfg(target_os = "windows")]
        let mut cmd = {
            let mut c = std::process::Command::new("rundll32");
            c.arg("url.dll,FileProtocolHandler");
            c
        };
        #[cfg(all(unix, not(target_os = "macos")))]
        let mut cmd = std::process::Command::new("xdg-open");
        cmd.arg(&o.url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        cmd.spawn().map(|_| ()).map_err(|e| Error::msg(format!("Couldn't open the browser: {e}")))
    }

    /// Desktop apps that skip the VPN are named by the user (routing rules on the process), not
    /// picked from a list
    pub async fn installed_apps(&self) -> Result<Vec<InstalledApp>> {
        Ok(Vec::new())
    }

    pub async fn tcp_ping(&self, o: TcpPingOptions) -> Result<DelayResult> {
        let timeout = Duration::from_millis(o.timeout_ms.clamp(200, 20_000));
        let host = o.host.trim_start_matches('[').trim_end_matches(']').to_string();
        let started = Instant::now();
        let fut = async {
            let mut addrs = tokio::net::lookup_host((host.as_str(), o.port)).await?;
            let addr = addrs.next().ok_or_else(|| std::io::Error::other("no address"))?;
            let connect_start = Instant::now();
            tokio::net::TcpStream::connect(addr).await?;
            Ok::<_, std::io::Error>(connect_start.elapsed())
        };
        let delay = match tokio::time::timeout(timeout, fut).await {
            Ok(Ok(d)) => d.as_millis() as i64,
            _ => -1,
        };
        let _ = started;
        Ok(DelayResult { delay_ms: delay })
    }

    pub async fn logs(&self) -> Result<LogsResult> {
        {
            let mut inner = self.inner.lock().await;
            let _ = self.core_exited(&mut inner); // pulls fresh lines from elevated cores
        }
        let lines = self.logs.lock().map(|l| l.iter().cloned().collect()).unwrap_or_default();
        Ok(LogsResult { lines })
    }

    /// Haptics are a phone thing; on desktop this is a no-op.
    pub async fn haptic(&self, _o: HapticOptions) -> Result<()> {
        Ok(())
    }

    /// Android's self-updates; desktop updates through Tauri's updater plugin instead.
    pub async fn update_status(&self) -> Result<UpdateStatus> {
        Err(Error::msg("Updates on desktop use the updater plugin"))
    }

    pub async fn update_download(&self, _o: UpdateDownloadOptions) -> Result<()> {
        Err(Error::msg("Updates on desktop use the updater plugin"))
    }

    pub async fn update_install(&self, _o: UpdateInstallOptions) -> Result<()> {
        Err(Error::msg("Updates on desktop use the updater plugin"))
    }
}

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */

/// An http(s) address, or an error: nothing else (file:, ftp:, …) is ever requested
fn web_url(url: &str) -> Result<reqwest::Url> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| Error::msg("That isn't a web address"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(Error::msg("Only http and https addresses can be requested"));
    }
    Ok(parsed)
}

/// A few redirects at most, and never from https to plain http
fn careful_redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() > MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        let was_https = attempt.previous().last().is_some_and(|u| u.scheme() == "https");
        if was_https && attempt.url().scheme() != "https" {
            return attempt.error("a redirect from https to http was refused");
        }
        attempt.follow()
    })
}

/// The response's body up to MAX_BODY, as text. Stops downloading there: a server can't fill
/// the app's memory with an endless answer.
async fn read_capped(mut resp: reqwest::Response) -> Result<String> {
    let mut body: Vec<u8> = Vec::new();
    while body.len() < MAX_BODY {
        let Some(chunk) = resp.chunk().await.map_err(|e| Error::msg(e.to_string()))? else { break };
        let room = MAX_BODY - body.len();
        body.extend_from_slice(&chunk[..chunk.len().min(room)]);
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

/// Times one GET until its response headers arrive; `None` on failure, a 5xx, or past `deadline`.
async fn probe_once(client: &reqwest::Client, url: &str, deadline: Instant) -> Option<i64> {
    let left = deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero())?;
    let start = Instant::now();
    let resp = client.get(url).timeout(left).send().await.ok()?;
    let ms = start.elapsed().as_millis() as i64;
    let ok = resp.status().as_u16() < 500;
    // Drain the (tiny) body so the connection goes back to the pool
    let _ = read_capped(resp).await;
    ok.then_some(ms)
}

fn hide_window(_cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        _cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/F"]);
        hide_window(&mut cmd);
        let _ = cmd.output();
    }
    #[cfg(unix)]
    {
        // Only kill it if it is still an xray process (pids get reused)
        let comm = Command::new("ps").args(["-p", &pid.to_string(), "-o", "comm="]).output();
        if let Ok(out) = comm {
            if String::from_utf8_lossy(&out.stdout).contains("xray") {
                let _ = Command::new("kill").arg(pid.to_string()).output();
            }
        }
    }
}

#[cfg(windows)]
fn is_elevated() -> bool {
    unsafe { windows_sys::Win32::UI::Shell::IsUserAnAdmin() != 0 }
}

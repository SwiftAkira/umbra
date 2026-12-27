use tauri::{command, AppHandle, Runtime};

use crate::models::*;
use crate::{Result, VpnExt};

#[command]
pub(crate) async fn capabilities<R: Runtime>(app: AppHandle<R>) -> Result<Capabilities> {
    app.vpn().capabilities().await
}

#[command]
pub(crate) async fn connect<R: Runtime>(app: AppHandle<R>, options: ConnectOptions) -> Result<()> {
    app.vpn().connect(options).await
}

#[command]
pub(crate) async fn disconnect<R: Runtime>(app: AppHandle<R>) -> Result<()> {
    app.vpn().disconnect().await
}

#[command]
pub(crate) async fn status<R: Runtime>(app: AppHandle<R>) -> Result<Status> {
    app.vpn().status().await
}

/// Raw JSON (Xray /debug/vars subset: `stats` + `observatory`) or null when not running
#[command]
pub(crate) async fn metrics<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>> {
    app.vpn().metrics().await
}

#[command]
pub(crate) async fn measure_delay<R: Runtime>(app: AppHandle<R>, options: UrlOptions) -> Result<DelayResult> {
    app.vpn().measure_delay(options).await
}

#[command]
pub(crate) async fn http_get<R: Runtime>(app: AppHandle<R>, options: UrlOptions) -> Result<HttpResult> {
    app.vpn().http_get(options).await
}

#[command]
pub(crate) async fn http_request<R: Runtime>(app: AppHandle<R>, options: HttpRequestOptions) -> Result<HttpResult> {
    app.vpn().http_request(options).await
}

#[command]
pub(crate) async fn open_url<R: Runtime>(app: AppHandle<R>, options: OpenUrlOptions) -> Result<()> {
    if !options.is_allowed() {
        return Err(crate::Error::msg("Only https links can be opened"));
    }
    app.vpn().open_url(options).await
}

#[command]
pub(crate) async fn tcp_ping<R: Runtime>(app: AppHandle<R>, options: TcpPingOptions) -> Result<DelayResult> {
    app.vpn().tcp_ping(options).await
}

#[command]
pub(crate) async fn logs<R: Runtime>(app: AppHandle<R>) -> Result<LogsResult> {
    app.vpn().logs().await
}

#[command]
pub(crate) async fn haptic<R: Runtime>(app: AppHandle<R>, options: HapticOptions) -> Result<()> {
    app.vpn().haptic(options).await
}

/// Android self-updates (desktop uses Tauri's updater plugin instead)
#[command]
pub(crate) async fn update_auto<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<()> {
    #[cfg(target_os = "android")]
    return app.vpn().update_auto(enabled).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, enabled);
        Err(crate::Error::msg("Only Android uses background APK installation"))
    }
}

#[command]
pub(crate) async fn update_status<R: Runtime>(app: AppHandle<R>) -> Result<UpdateStatus> {
    app.vpn().update_status().await
}

#[command]
pub(crate) async fn update_download<R: Runtime>(app: AppHandle<R>, options: UpdateDownloadOptions) -> Result<()> {
    app.vpn().update_download(options).await
}

#[command]
pub(crate) async fn update_install<R: Runtime>(app: AppHandle<R>, options: UpdateInstallOptions) -> Result<()> {
    app.vpn().update_install(options).await
}

/// Android: the phone's launchable apps, to choose ones that skip the VPN. Empty elsewhere.
#[command]
pub(crate) async fn installed_apps<R: Runtime>(app: AppHandle<R>) -> Result<Vec<InstalledApp>> {
    app.vpn().installed_apps().await
}

/// Only Android runs health checks while the UI is suspended.
#[command]
pub(crate) async fn diagnostics<R: Runtime>(app: AppHandle<R>, start: Option<i64>) -> Result<String> {
    #[cfg(target_os = "android")]
    return app.vpn().diagnostics(start).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, start);
        Ok(String::new())
    }
}

/// Android's user-selected mock location provider. None removes our overrides.
#[command]
pub(crate) async fn mock_location<R: Runtime>(
    app: AppHandle<R>,
    since: Option<u64>,
    point: Option<[f64; 2]>,
) -> Result<String> {
    #[cfg(target_os = "android")]
    return app.vpn().mock_location(since, point).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, since, point);
        Ok("unsupported".into())
    }
}

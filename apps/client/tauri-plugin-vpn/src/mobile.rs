//! Android / iOS: every command is forwarded to the native plugin
//! (`app.umbra.vpn.VpnPlugin` in Kotlin, `VpnPlugin` in Swift).
//! Native calls block until the OS answers (e.g. the VPN permission dialog),
//! so they run on a blocking thread.

use serde::{de::DeserializeOwned, Serialize};
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::*;
use crate::{Error, Result};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_vpn);

pub fn init<R: Runtime, C: DeserializeOwned>(_app: &AppHandle<R>, api: PluginApi<R, C>) -> crate::Result<Vpn<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.umbra.vpn", "VpnPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_vpn)?;
    Ok(Vpn(handle))
}

pub struct Vpn<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
struct Empty {}

impl<R: Runtime> Vpn<R> {
    async fn call<P, T>(&self, cmd: &'static str, payload: P) -> Result<T>
    where
        P: Serialize + Send + 'static,
        T: DeserializeOwned + Send + 'static,
    {
        let handle = self.0.clone();
        tauri::async_runtime::spawn_blocking(move || handle.run_mobile_plugin::<T>(cmd, payload))
            .await
            .map_err(|e| Error::msg(e.to_string()))?
            .map_err(Into::into)
    }

    pub async fn capabilities(&self) -> Result<Capabilities> {
        self.call("capabilities", Empty {}).await
    }

    pub async fn connect(&self, opts: ConnectOptions) -> Result<()> {
        let _: serde_json::Value = self.call("connect", opts).await?;
        Ok(())
    }

    pub async fn disconnect(&self) -> Result<()> {
        let _: serde_json::Value = self.call("disconnect", Empty {}).await?;
        Ok(())
    }

    pub async fn status(&self) -> Result<Status> {
        self.call("status", Empty {}).await
    }

    pub async fn metrics(&self) -> Result<Option<String>> {
        let r: MetricsResult = self.call("metrics", Empty {}).await?;
        Ok(r.json.filter(|s| !s.is_empty()))
    }

    pub async fn measure_delay(&self, o: UrlOptions) -> Result<DelayResult> {
        self.call("measureDelay", o).await
    }

    pub async fn http_get(&self, o: UrlOptions) -> Result<HttpResult> {
        self.call("httpGet", o).await
    }

    pub async fn http_request(&self, o: HttpRequestOptions) -> Result<HttpResult> {
        if o.checked_method().is_none() {
            return Err(crate::Error::msg("Method not allowed"));
        }
        self.call("httpRequest", o).await
    }

    pub async fn open_url(&self, o: OpenUrlOptions) -> Result<()> {
        let _: serde_json::Value = self.call("openUrl", o).await?;
        Ok(())
    }

    pub async fn tcp_ping(&self, o: TcpPingOptions) -> Result<DelayResult> {
        self.call("tcpPing", o).await
    }

    pub async fn logs(&self) -> Result<LogsResult> {
        self.call("logs", Empty {}).await
    }

    #[cfg(target_os = "android")]
    pub async fn diagnostics(&self, start: Option<i64>) -> Result<String> {
        #[derive(serde::Deserialize)]
        struct Recording {
            events: String,
        }
        let result: Recording = self.call("diagnostics", serde_json::json!({ "start": start })).await?;
        Ok(result.events)
    }

    #[cfg(target_os = "android")]
    pub async fn mock_location(&self, since: Option<u64>, point: Option<[f64; 2]>) -> Result<String> {
        #[derive(serde::Deserialize)]
        struct Reply {
            status: String,
        }
        let payload = serde_json::json!({ "since": since, "point": point });
        let reply: Reply = self.call("mockLocation", payload).await?;
        Ok(reply.status)
    }

    pub async fn haptic(&self, o: HapticOptions) -> Result<()> {
        let _: serde_json::Value = self.call("haptic", o).await?;
        Ok(())
    }

    #[cfg(target_os = "android")]
    pub async fn update_auto(&self, enabled: bool) -> Result<()> {
        let _: serde_json::Value = self.call("updateAuto", serde_json::json!({ "enabled": enabled })).await?;
        Ok(())
    }

    /// Android only (`AppUpdates.kt`); iOS has no such command and answers with an error
    pub async fn update_status(&self) -> Result<UpdateStatus> {
        self.call("updateStatus", Empty {}).await
    }

    pub async fn update_download(&self, o: UpdateDownloadOptions) -> Result<()> {
        let _: serde_json::Value = self.call("updateDownload", o).await?;
        Ok(())
    }

    pub async fn installed_apps(&self) -> Result<Vec<InstalledApp>> {
        #[cfg(target_os = "android")]
        {
            let r: InstalledAppsResult = self.call("installedApps", Empty {}).await?;
            Ok(r.apps)
        }
        // iOS can't let single apps skip the VPN (that takes device management)
        #[cfg(not(target_os = "android"))]
        Ok(Vec::new())
    }

    pub async fn update_install(&self, o: UpdateInstallOptions) -> Result<()> {
        let _: serde_json::Value = self.call("updateInstall", o).await?;
        Ok(())
    }
}

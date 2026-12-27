//! umbra VPN engine as a Tauri plugin.
//!
//! The UI builds a complete Xray-core JSON config and calls `connect`.
//! - Desktop (Windows / macOS / Linux): runs the bundled `xray` binary, sets the
//!   system proxy or creates a TUN interface, and reads live traffic counters
//!   from Xray's metrics endpoint.
//! - Android / iOS: forwards every command to the Kotlin (`VpnService`) or Swift
//!   (`NEPacketTunnelProvider`) side, which runs Xray as a library.

use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, RunEvent, Runtime,
};

pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(target_os = "macos")]
pub use desktop::mac_session::run_if_requested as run_mac_vpn_session;
#[cfg(mobile)]
mod mobile;

mod commands;
mod error;
mod models;

pub use error::{Error, Result};

#[cfg(desktop)]
use desktop::Vpn;
#[cfg(mobile)]
use mobile::Vpn;

/// Access the VPN engine from any Tauri manager (`app.vpn()`).
pub trait VpnExt<R: Runtime> {
    fn vpn(&self) -> &Vpn<R>;
}

impl<R: Runtime, T: Manager<R>> VpnExt<R> for T {
    fn vpn(&self) -> &Vpn<R> {
        self.state::<Vpn<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("vpn")
        .invoke_handler(tauri::generate_handler![
            commands::capabilities,
            commands::connect,
            commands::disconnect,
            commands::status,
            commands::metrics,
            commands::measure_delay,
            commands::http_get,
            commands::http_request,
            commands::open_url,
            commands::tcp_ping,
            commands::logs,
            commands::diagnostics,
            commands::mock_location,
            commands::haptic,
            commands::update_auto,
            commands::update_status,
            commands::update_download,
            commands::update_install,
            commands::installed_apps,
        ])
        .setup(|app, api| {
            #[cfg(mobile)]
            let vpn = mobile::init(app, api)?;
            #[cfg(desktop)]
            let vpn = desktop::init(app, api)?;
            app.manage(vpn);
            Ok(())
        })
        .on_event(|app, event| {
            // Never leave the system proxy pointing at a dead port, or Xray running, after we quit.
            if let RunEvent::Exit = event {
                #[cfg(desktop)]
                app.vpn().shutdown_blocking();
                #[cfg(mobile)]
                let _ = app;
            }
        })
        .build()
}

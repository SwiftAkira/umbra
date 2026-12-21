// Prevents an extra console window on Windows in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "macos")]
    tauri_plugin_vpn::run_mac_vpn_session();
    umbra_lib::run()
}

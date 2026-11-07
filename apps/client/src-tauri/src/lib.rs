#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_vpn::init());

    #[cfg(desktop)]
    {
        // Updates only exist in builds that were given the update signing key: CI adds
        // the updater's settings (public key and where to look) to the config then.
        if context.config().plugins.0.contains_key("updater") {
            builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
        }
        builder = builder.plugin(tauri_plugin_process::init());
    }

    builder.run(context).expect("error while running Umbra");
}

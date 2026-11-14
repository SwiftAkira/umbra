use tauri::{plugin::TauriPlugin, Runtime, Url};

/// The window only ever shows the app itself. Web pages open in the system's browser (the VPN
/// plugin's open_url), so anything that tries to take the window to a website is stopped: a page
/// from elsewhere has no business in here, and a bug in the UI can't be used to send what the
/// app knows (the device's token) away in an address.
fn stays_in_app(url: &Url) -> bool {
    // Development: the dev server may be on another address (a phone reaching the computer)
    if cfg!(debug_assertions) {
        return true;
    }
    match url.scheme() {
        // Windows and Android serve the app from http(s)://tauri.localhost
        "http" | "https" => matches!(url.host_str(), Some("tauri.localhost" | "localhost" | "127.0.0.1")),
        // tauri://localhost elsewhere, about:blank, …
        _ => true,
    }
}

fn stay_in_app<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("stay-in-app")
        .on_navigation(|_webview, url| stays_in_app(url))
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(stay_in_app())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_stays_on_the_app() {
        let go = |u: &str| stays_in_app(&Url::parse(u).unwrap());
        if cfg!(debug_assertions) {
            assert!(go("http://192.168.1.20:1420/"));
            return;
        }
        for own in ["tauri://localhost/", "tauri://localhost/index.html", "http://tauri.localhost/", "https://tauri.localhost/", "about:blank"] {
            assert!(go(own), "{own}");
        }
        for elsewhere in ["https://example.com/?t=umb_secret", "http://tauri.localhost.example.com/", "https://localhost.example.com/", "http://192.168.1.1/"] {
            assert!(!go(elsewhere), "{elsewhere}");
        }
    }
}

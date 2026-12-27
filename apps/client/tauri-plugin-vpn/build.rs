const COMMANDS: &[&str] = &[
    "capabilities",
    "connect",
    "disconnect",
    "status",
    "metrics",
    "measure_delay",
    "http_get",
    "http_request",
    "open_url",
    "tcp_ping",
    "logs",
    "diagnostics",
    "mock_location",
    "haptic",
    "update_auto",
    "update_status",
    "update_download",
    "update_install",
    "installed_apps",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}

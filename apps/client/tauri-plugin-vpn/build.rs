const COMMANDS: &[&str] = &[
    "capabilities",
    "connect",
    "disconnect",
    "status",
    "metrics",
    "measure_delay",
    "http_get",
    "tcp_ping",
    "logs",
    "haptic",
    "update_status",
    "update_download",
    "update_install",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}

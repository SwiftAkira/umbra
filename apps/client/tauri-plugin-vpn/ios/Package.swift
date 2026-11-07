// swift-tools-version:5.9
//
// The Tauri side of the iOS VPN plugin. It runs inside the app and talks to the
// PacketTunnel extension (see ./PacketTunnel) through NetworkExtension.
// Xray itself only lives in the extension, so this package does not link XrayBridge.
//
// NOTE: the product name must equal the plugin crate's Cargo package name.
import PackageDescription

let package = Package(
    name: "tauri-plugin-vpn",
    platforms: [
        .iOS(.v15),
    ],
    products: [
        .library(
            name: "tauri-plugin-vpn",
            type: .static,
            targets: ["tauri-plugin-vpn"]),
    ],
    dependencies: [
        .package(name: "Tauri", path: "../.tauri/tauri-api"),
    ],
    targets: [
        .target(
            name: "tauri-plugin-vpn",
            dependencies: [
                .byName(name: "Tauri"),
            ],
            path: "Sources/VpnPlugin",
            linkerSettings: [
                .linkedFramework("NetworkExtension"),
                .linkedFramework("Network"),
            ]),
    ]
)

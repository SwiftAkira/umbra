import Foundation
import NetworkExtension
import os.log
import XrayBridge

/// The iOS VPN itself. iOS runs this in a separate, memory-limited process
/// (~50 MB). It configures the tunnel interface and hands its file
/// descriptor to Xray (XrayBridge, built with gomobile from native/xraybridge).
///
/// The app talks to it with `sendProviderMessage` – see `handleAppMessage`.
final class PacketTunnelProvider: NEPacketTunnelProvider {
    private let log = OSLog(subsystem: "io.github.swiftakira.umbra.tunnel", category: "tunnel")
    private let work = DispatchQueue(label: "umbra.tunnel", qos: .userInitiated)

    private static let tunAddress = "172.19.0.1"
    private static let tunMask = "255.255.255.252"
    private static let tunAddress6 = "fdfe:dcba:9876::1"
    /// Virtual DNS server inside the tunnel; Xray answers all port-53 traffic itself.
    private static let dnsServer = "172.19.0.2"
    private static let mtu = 1500
    /// Stay well under the extension's memory limit
    private static let memoryLimitMB = 40

    override func startTunnel(options: [String: NSObject]?, completionHandler: @escaping (Error?) -> Void) {
        let fromApp = options?["config"] as? String
        let saved = (protocolConfiguration as? NETunnelProviderProtocol)?.providerConfiguration?["config"] as? String
        guard let config = fromApp ?? saved, !config.isEmpty else {
            completionHandler(Self.error("No configuration was provided"))
            return
        }

        let settings = NEPacketTunnelNetworkSettings(tunnelRemoteAddress: "127.0.0.1")
        let v4 = NEIPv4Settings(addresses: [Self.tunAddress], subnetMasks: [Self.tunMask])
        v4.includedRoutes = [NEIPv4Route.default()]
        settings.ipv4Settings = v4
        let v6 = NEIPv6Settings(addresses: [Self.tunAddress6], networkPrefixLengths: [126])
        v6.includedRoutes = [NEIPv6Route.default()]
        settings.ipv6Settings = v6
        let dns = NEDNSSettings(servers: [Self.dnsServer])
        dns.matchDomains = [""] // every domain goes to our DNS
        settings.dnsSettings = dns
        settings.mtu = NSNumber(value: Self.mtu)

        setTunnelNetworkSettings(settings) { [weak self] error in
            guard let self else { return }
            if let error {
                os_log("setTunnelNetworkSettings failed: %{public}@", log: self.log, type: .error, error.localizedDescription)
                completionHandler(error)
                return
            }
            self.work.async {
                guard let fd = self.tunnelFileDescriptor() else {
                    completionHandler(Self.error("Could not find the tunnel interface"))
                    return
                }
                XraybridgeSetMemoryLimit(Self.memoryLimitMB)
                var startError: NSError?
                // Geo files (geoip.dat / geosite.dat) are bundled in the extension's resources.
                let ok = XraybridgeStart(config, Bundle.main.resourcePath, Int(fd), nil, &startError)
                if !ok || startError != nil {
                    let msg = startError?.localizedDescription ?? "Xray failed to start"
                    os_log("xray start failed: %{public}@", log: self.log, type: .error, msg)
                    completionHandler(Self.error(msg))
                    return
                }
                XraybridgeFreeMemory()
                os_log("tunnel up, xray %{public}@", log: self.log, type: .info, XraybridgeVersion())
                completionHandler(nil)
            }
        }
    }

    override func stopTunnel(with reason: NEProviderStopReason, completionHandler: @escaping () -> Void) {
        work.async {
            var err: NSError?
            _ = XraybridgeStop(&err)
            completionHandler()
        }
    }

    /// Requests from the app (VpnPlugin.providerRequest): {"cmd": "...", ...} → JSON reply.
    override func handleAppMessage(_ messageData: Data, completionHandler: ((Data?) -> Void)?) {
        guard let req = (try? JSONSerialization.jsonObject(with: messageData)) as? [String: Any],
              let cmd = req["cmd"] as? String
        else {
            completionHandler?(nil)
            return
        }
        work.async {
            var res: [String: Any] = [:]
            let timeout = (req["timeoutMs"] as? NSNumber)?.intValue ?? 8000
            switch cmd {
            case "metrics":
                let json = XraybridgeQueryMetrics()
                res["json"] = json.isEmpty ? NSNull() : json
            case "measureDelay":
                let url = req["url"] as? String ?? "https://www.gstatic.com/generate_204"
                res["delayMs"] = NSNumber(value: XraybridgeMeasureDelay(url, timeout))
            case "httpGet":
                var err: NSError?
                let raw = XraybridgeHttpGet(req["url"] as? String ?? "", timeout, &err)
                if let err {
                    res["error"] = err.localizedDescription
                } else if let data = raw.data(using: .utf8),
                          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    res = obj
                } else {
                    res["error"] = "Invalid response"
                }
            case "httpRequest":
                var request: [String: Any] = ["url": req["url"] as? String ?? "", "method": req["method"] as? String ?? "GET",
                                              "headers": req["headers"] as? [String: String] ?? [:]]
                if let body = req["body"] as? String { request["body"] = body }
                var err: NSError?
                let json = (try? JSONSerialization.data(withJSONObject: request)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                let raw = XraybridgeHttpRequest(json, timeout, &err)
                if let err {
                    res["error"] = err.localizedDescription
                } else if let data = raw.data(using: .utf8),
                          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    res = obj
                } else {
                    res["error"] = "Invalid response"
                }
            case "logs":
                res["lines"] = XraybridgeRecentLogs().split(separator: "\n").map(String.init)
            case "version":
                res["version"] = XraybridgeVersion()
            default:
                res["error"] = "unknown command \(cmd)"
            }
            completionHandler?(try? JSONSerialization.data(withJSONObject: res))
        }
    }

    override func sleep(completionHandler: @escaping () -> Void) {
        completionHandler()
    }

    override func wake() {}

    // MARK: - helpers

    private static func error(_ message: String) -> NSError {
        NSError(domain: "io.github.swiftakira.umbra.tunnel", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    /// Finds the utun file descriptor that NEPacketTunnelProvider opened for us.
    /// iOS doesn't expose it, so scan open descriptors for the utun kernel
    /// control socket – the same technique WireGuard's iOS app uses.
    private func tunnelFileDescriptor() -> Int32? {
        var info = CtlInfo()
        withUnsafeMutableBytes(of: &info.ctl_name) { raw in
            let name = Array("com.apple.net.utun_control".utf8)
            for (i, b) in name.enumerated() where i < raw.count - 1 { raw[i] = b }
        }
        for fd: Int32 in 0...1024 {
            var addr = SockaddrCtl()
            var len = socklen_t(MemoryLayout<SockaddrCtl>.size)
            let ret = withUnsafeMutablePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { getpeername(fd, $0, &len) }
            }
            if ret != 0 || addr.sc_family != UInt8(AF_SYSTEM) { continue }
            if info.ctl_id == 0 {
                if ioctl(fd, CTLIOCGINFO, &info) != 0 { continue }
            }
            if addr.sc_id == info.ctl_id { return fd }
        }
        // Last resort: private KVC path that worked on older iOS versions.
        if let fd = (packetFlow.value(forKeyPath: "socket.fileDescriptor") as? NSNumber)?.int32Value, fd > 0 {
            return fd
        }
        return nil
    }
}

// MARK: - <sys/kern_control.h> (not exported to Swift on iOS)

/// _IOWR('N', 3, struct ctl_info)
private let CTLIOCGINFO: UInt = 0xC064_4E03

/// struct ctl_info { u_int32_t ctl_id; char ctl_name[96]; }
private struct CtlInfo {
    var ctl_id: UInt32 = 0
    var ctl_name: (
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8,
        UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8, UInt8
    ) = (
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    )
}

/// struct sockaddr_ctl { u_char sc_len; u_char sc_family; u_int16_t ss_sysaddr;
///                       u_int32_t sc_id; u_int32_t sc_unit; u_int32_t sc_reserved[5]; }
private struct SockaddrCtl {
    var sc_len: UInt8 = 0
    var sc_family: UInt8 = 0
    var ss_sysaddr: UInt16 = 0
    var sc_id: UInt32 = 0
    var sc_unit: UInt32 = 0
    var sc_reserved: (UInt32, UInt32, UInt32, UInt32, UInt32) = (0, 0, 0, 0, 0)
}

import Foundation
import Network
import NetworkExtension
import Tauri
import UIKit
import WebKit

// MARK: - Arguments (match the desktop/Android commands 1:1)

struct ConnectArgs: Decodable {
    let config: String
    let mode: String?
    let socksPort: Int?
    let httpPort: Int?
    let metricsPort: Int?
    let sessionName: String?
}

struct DelayArgs: Decodable {
    let url: String?
    let timeoutMs: Int?
}

struct HttpGetArgs: Decodable {
    let url: String
    let timeoutMs: Int?
    let direct: Bool?
}

struct HttpRequestArgs: Decodable {
    let url: String
    let method: String?
    let headers: [String: String]?
    let body: String?
    let timeoutMs: Int?
    let direct: Bool?
}

struct OpenUrlArgs: Decodable {
    let url: String
}

struct HapticArgs: Decodable {
    let kind: String
}

struct TcpPingArgs: Decodable {
    let host: String
    let port: Int
    let timeoutMs: Int?
}

// MARK: - Responses

struct EmptyResponse: Encodable {}

struct CapabilitiesResponse: Encodable {
    let platform = "ios"
    let mobile = true
    let modes = ["tun"]
    let coreVersion: String?
}

struct StatusResponse: Encodable {
    let state: String
    let error: String?
    let since: Int64?
}

struct MetricsResponse: Encodable {
    let json: String?
}

struct DelayResponse: Encodable {
    let delayMs: Int64
}

struct HttpResponse: Encodable {
    let status: Int
    let body: String
}

struct LogsResponse: Encodable {
    let lines: [String]
}

enum VpnError: LocalizedError {
    case permissionDenied
    case timeout(String)
    case notConnected
    case noResponse
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .permissionDenied: return "VPN permission denied"
        case .timeout(let what): return "Timed out while \(what)"
        case .notConnected: return "The VPN is not connected"
        case .noResponse: return "The tunnel did not answer"
        case .failed(let msg): return msg
        }
    }
}

/// Xray version embedded in the PacketTunnel extension (keep in sync with native/xraybridge/go.mod).
private let coreVersion = "26.10.31"
private let maxBody = 1 << 20
/// "Target state reached" result used by the status waiters
private let reached: Result<Void, Error> = .success(())

// MARK: - Plugin

class VpnPlugin: Plugin {
    private var tunnelManager: NETunnelProviderManager?
    private var lastError: String?
    private let queue = DispatchQueue(label: "umbra.plugin", qos: .userInitiated)

    private var providerBundleId: String {
        (Bundle.main.bundleIdentifier ?? "io.github.swiftakira.umbra") + ".PacketTunnel"
    }

    @objc public func capabilities(_ invoke: Invoke) {
        invoke.resolve(CapabilitiesResponse(coreVersion: coreVersion))
    }

    @objc public func connect(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(ConnectArgs.self)
        Task {
            do {
                let m = try await self.prepareManager(config: args.config, name: args.sessionName ?? "umbra")
                let conn = m.connection
                if conn.status == .connected || conn.status == .connecting || conn.status == .reasserting {
                    conn.stopVPNTunnel()
                    try? await self.waitForStatus(conn, timeout: 8, what: "restarting the VPN") { s, _ in
                        (s == .disconnected || s == .invalid) ? reached : nil
                    }
                }
                self.lastError = nil
                try conn.startVPNTunnel(options: ["config": args.config as NSString])
                try await self.waitForStatus(conn, timeout: 25, what: "starting the VPN") { s, sawStart in
                    switch s {
                    case .connected: return reached
                    case .disconnected, .invalid: return sawStart ? Result<Void, Error>.failure(VpnError.failed("The VPN stopped while starting")) : nil
                    default: return nil
                    }
                }
                invoke.resolve(EmptyResponse())
            } catch {
                var message = error.localizedDescription
                if let m = self.tunnelManager, let reason = await self.lastDisconnectReason(m.connection) {
                    message = reason
                }
                self.lastError = message
                invoke.reject(message)
            }
        }
    }

    @objc public func disconnect(_ invoke: Invoke) {
        Task {
            guard let m = try? await self.loadManager(createIfMissing: false) else {
                invoke.resolve(EmptyResponse())
                return
            }
            let conn = m.connection
            if conn.status == .disconnected || conn.status == .invalid {
                invoke.resolve(EmptyResponse())
                return
            }
            conn.stopVPNTunnel()
            try? await self.waitForStatus(conn, timeout: 6, what: "stopping the VPN") { s, _ in
                (s == .disconnected || s == .invalid) ? reached : nil
            }
            invoke.resolve(EmptyResponse())
        }
    }

    @objc public func status(_ invoke: Invoke) {
        Task {
            let m = try? await self.loadManager(createIfMissing: false)
            guard let conn = m?.connection else {
                invoke.resolve(StatusResponse(state: "disconnected", error: self.lastError, since: nil))
                return
            }
            let state: String
            switch conn.status {
            case .connected: state = "connected"
            case .connecting, .reasserting: state = "connecting"
            case .disconnecting: state = "disconnecting"
            default: state = self.lastError == nil ? "disconnected" : "error"
            }
            let since = conn.status == .connected ? conn.connectedDate.map { Int64($0.timeIntervalSince1970 * 1000) } : nil
            invoke.resolve(StatusResponse(state: state, error: self.lastError, since: since))
        }
    }

    @objc public func metrics(_ invoke: Invoke) {
        Task {
            let res = try? await self.providerRequest(["cmd": "metrics"])
            invoke.resolve(MetricsResponse(json: res?["json"] as? String))
        }
    }

    @objc public func measureDelay(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(DelayArgs.self)
        let timeout = args.timeoutMs ?? 6000
        Task {
            let res = try? await self.providerRequest(
                ["cmd": "measureDelay", "url": args.url ?? "https://www.gstatic.com/generate_204", "timeoutMs": timeout],
                timeout: Double(timeout) / 1000 + 3)
            let ms = (res?["delayMs"] as? NSNumber)?.int64Value ?? -1
            invoke.resolve(DelayResponse(delayMs: ms))
        }
    }

    @objc public func httpGet(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(HttpGetArgs.self)
        let timeout = args.timeoutMs ?? 8000
        Task {
            do {
                if args.direct != true, await self.isConnected() {
                    let res = try await self.providerRequest(
                        ["cmd": "httpGet", "url": args.url, "timeoutMs": timeout],
                        timeout: Double(timeout) / 1000 + 3)
                    if let err = res["error"] as? String { throw VpnError.failed(err) }
                    invoke.resolve(HttpResponse(
                        status: (res["status"] as? NSNumber)?.intValue ?? 0,
                        body: res["body"] as? String ?? ""))
                } else {
                    // Not connected (or explicitly direct): a normal request from the app.
                    invoke.resolve(try await self.directGet(args.url, timeoutMs: timeout))
                }
            } catch {
                invoke.reject(error.localizedDescription)
            }
        }
    }

    /// Any request (the account API), through the tunnel while it's up unless `direct`
    @objc public func httpRequest(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(HttpRequestArgs.self)
        let timeout = args.timeoutMs ?? 8000
        let method = (args.method ?? "GET").uppercased()
        guard ["GET", "POST", "PUT", "PATCH", "DELETE"].contains(method) else {
            invoke.reject("Method not allowed")
            return
        }
        Task {
            do {
                if args.direct != true, await self.isConnected() {
                    var msg: [String: Any] = ["cmd": "httpRequest", "url": args.url, "method": method,
                                              "headers": args.headers ?? [:], "timeoutMs": timeout]
                    if let body = args.body { msg["body"] = body }
                    let res = try await self.providerRequest(msg, timeout: Double(timeout) / 1000 + 3)
                    if let err = res["error"] as? String { throw VpnError.failed(err) }
                    invoke.resolve(HttpResponse(
                        status: (res["status"] as? NSNumber)?.intValue ?? 0,
                        body: res["body"] as? String ?? ""))
                } else {
                    invoke.resolve(try await self.directRequest(args.url, method: method, headers: args.headers ?? [:],
                                                                body: args.body, timeoutMs: timeout))
                }
            } catch {
                invoke.reject(error.localizedDescription)
            }
        }
    }

    /// Opens a web page (the checkout) in Safari; https only
    @objc public func openUrl(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(OpenUrlArgs.self)
        let s = args.url
        let allowed = !s.contains(where: { $0.isWhitespace || $0.isNewline })
            && (s.hasPrefix("https://") || s.hasPrefix("http://127.0.0.1:") || s.hasPrefix("http://localhost:"))
        guard allowed, let url = URL(string: s) else {
            invoke.reject("Only https links can be opened")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { ok in
                if ok { invoke.resolve() } else { invoke.reject("Couldn't open the browser") }
            }
        }
    }

    @objc public func tcpPing(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(TcpPingArgs.self)
        guard let port = NWEndpoint.Port(rawValue: UInt16(clamping: args.port)) else {
            invoke.resolve(DelayResponse(delayMs: -1))
            return
        }
        let timeout = Double(args.timeoutMs ?? 3000) / 1000
        let conn = NWConnection(host: NWEndpoint.Host(args.host), port: port, using: .tcp)
        let start = DispatchTime.now()
        let lock = NSLock()
        var done = false
        func finish(_ ms: Int64) {
            lock.lock()
            if done { lock.unlock(); return }
            done = true
            lock.unlock()
            conn.cancel()
            invoke.resolve(DelayResponse(delayMs: ms))
        }
        conn.stateUpdateHandler = { state in
            switch state {
            case .ready:
                finish(Int64((DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000))
            case .failed, .waiting:
                finish(-1)
            default:
                break
            }
        }
        conn.start(queue: queue)
        queue.asyncAfter(deadline: .now() + timeout) { finish(-1) }
    }

    @objc public func logs(_ invoke: Invoke) {
        Task {
            let res = try? await self.providerRequest(["cmd": "logs"])
            invoke.resolve(LogsResponse(lines: res?["lines"] as? [String] ?? []))
        }
    }

    /// Taptic Engine feedback. Respects the system "System Haptics" setting.
    @objc public func haptic(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(HapticArgs.self)
        DispatchQueue.main.async {
            switch args.kind {
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "warning": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            case "selection": UISelectionFeedbackGenerator().selectionChanged()
            case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
        }
        invoke.resolve()
    }

    // MARK: - NETunnelProviderManager

    private func loadManager(createIfMissing: Bool) async throws -> NETunnelProviderManager? {
        if let m = tunnelManager { return m }
        let all = try await NETunnelProviderManager.loadAllFromPreferences()
        let bundleId = providerBundleId
        if let existing = all.first(where: {
            ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == bundleId
        }) {
            tunnelManager = existing
            return existing
        }
        guard createIfMissing else { return nil }
        let m = NETunnelProviderManager()
        tunnelManager = m
        return m
    }

    /// Creates/updates the VPN profile in iOS Settings. The first save shows the
    /// system "Allow Umbra to add VPN configurations?" prompt.
    private func prepareManager(config: String, name: String) async throws -> NETunnelProviderManager {
        guard let m = try await loadManager(createIfMissing: true) else { throw VpnError.failed("Could not create the VPN profile") }
        let proto = (m.protocolConfiguration as? NETunnelProviderProtocol) ?? NETunnelProviderProtocol()
        proto.providerBundleIdentifier = providerBundleId
        proto.serverAddress = "umbra"
        // Kept so iOS can restart the tunnel by itself (e.g. after a reboot with On Demand)
        proto.providerConfiguration = ["config": config, "sessionName": name]
        proto.disconnectOnSleep = false
        m.protocolConfiguration = proto
        m.localizedDescription = "umbra"
        m.isEnabled = true
        do {
            try await m.saveToPreferences()
        } catch {
            let ns = error as NSError
            if ns.domain == NEVPNErrorDomain, ns.code == NEVPNError.configurationReadWriteFailed.rawValue {
                throw VpnError.permissionDenied
            }
            throw error
        }
        // Required after saving, otherwise the first start fails with "configuration invalid"
        try await m.loadFromPreferences()
        return m
    }

    private func isConnected() async -> Bool {
        guard let m = try? await loadManager(createIfMissing: false) else { return false }
        return m.connection.status == .connected
    }

    /// Waits until `decide` returns a result for the connection's status.
    /// `decide` gets the status and whether a connecting phase has been seen.
    private func waitForStatus(
        _ conn: NEVPNConnection,
        timeout: TimeInterval,
        what: String,
        decide: @escaping (NEVPNStatus, Bool) -> Result<Void, Error>?
    ) async throws {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
            let lock = NSLock()
            var done = false
            var sawStart = false
            var token: NSObjectProtocol?

            func evaluate(_ status: NEVPNStatus) {
                lock.lock()
                if done { lock.unlock(); return }
                if status == .connecting || status == .reasserting || status == .connected { sawStart = true }
                guard let result = decide(status, sawStart) else { lock.unlock(); return }
                done = true
                lock.unlock()
                if let t = token { NotificationCenter.default.removeObserver(t) }
                cont.resume(with: result)
            }

            token = NotificationCenter.default.addObserver(
                forName: .NEVPNStatusDidChange, object: conn, queue: nil
            ) { _ in evaluate(conn.status) }
            evaluate(conn.status)

            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                lock.lock()
                if done { lock.unlock(); return }
                done = true
                lock.unlock()
                if let t = token { NotificationCenter.default.removeObserver(t) }
                cont.resume(throwing: VpnError.timeout(what))
            }
        }
    }

    private func lastDisconnectReason(_ conn: NEVPNConnection) async -> String? {
        guard #available(iOS 16.0, *) else { return nil }
        return await withCheckedContinuation { (cont: CheckedContinuation<String?, Never>) in
            conn.fetchLastDisconnectError { error in
                guard let error = error as NSError? else { return cont.resume(returning: nil) }
                if let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError {
                    return cont.resume(returning: underlying.localizedDescription)
                }
                cont.resume(returning: error.localizedDescription)
            }
        }
    }

    // MARK: - Talking to the extension

    /// Sends {"cmd": …} to PacketTunnelProvider.handleAppMessage and returns its JSON reply.
    private func providerRequest(_ payload: [String: Any], timeout: TimeInterval = 10) async throws -> [String: Any] {
        guard let m = try await loadManager(createIfMissing: false),
              let session = m.connection as? NETunnelProviderSession,
              session.status == .connected
        else { throw VpnError.notConnected }
        let data = try JSONSerialization.data(withJSONObject: payload)
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<[String: Any], Error>) in
            let lock = NSLock()
            var done = false
            func finish(_ r: Result<[String: Any], Error>) {
                lock.lock()
                if done { lock.unlock(); return }
                done = true
                lock.unlock()
                cont.resume(with: r)
            }
            do {
                try session.sendProviderMessage(data) { response in
                    guard let response,
                          let obj = try? JSONSerialization.jsonObject(with: response) as? [String: Any]
                    else { return finish(.failure(VpnError.noResponse)) }
                    finish(.success(obj))
                }
            } catch {
                finish(.failure(error))
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                finish(.failure(VpnError.timeout("waiting for the tunnel")))
            }
        }
    }

    private func directGet(_ urlString: String, timeoutMs: Int) async throws -> HttpResponse {
        try await directRequest(urlString, method: "GET", headers: [:], body: nil, timeoutMs: timeoutMs)
    }

    private func directRequest(_ urlString: String, method: String, headers: [String: String], body: String?,
                               timeoutMs: Int) async throws -> HttpResponse {
        guard let url = URL(string: urlString) else { throw VpnError.failed("Invalid URL") }
        // Web addresses only (URLSession would also read file: and data: addresses)
        let scheme = (url.scheme ?? "").lowercased()
        guard scheme == "https" || scheme == "http" else {
            throw VpnError.failed("Only http and https addresses can be requested")
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Double(timeoutMs) / 1000)
        req.httpMethod = method
        req.setValue("umbra", forHTTPHeaderField: "User-Agent")
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        if let body { req.httpBody = Data(body.utf8) }
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let body = String(decoding: data.prefix(maxBody), as: UTF8.self)
        return HttpResponse(status: status, body: body)
    }
}

@_cdecl("init_plugin_vpn")
func initPlugin() -> Plugin {
    return VpnPlugin()
}

package app.umbra.vpn

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.view.ViewCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.util.concurrent.Executors
import xraybridge.Xraybridge

@InvokeArg
class ConnectArgs {
    var config: String = ""
    var mode: String = "tun"
    var socksPort: Int = 10808
    var httpPort: Int = 10809
    var metricsPort: Int = 10813
    var sessionName: String = "umbra"
    /** Apps (package names) that don't use the VPN at all */
    var excludedApps: List<String> = emptyList()
}

@InvokeArg
class DelayArgs {
    var fresh: Boolean = false
    var url: String = "https://www.google.com/generate_204"
    var timeoutMs: Int = 6000
}

@InvokeArg
class HttpGetArgs {
    var url: String = ""
    var timeoutMs: Int = 8000
    var direct: Boolean = false
}

@InvokeArg
class HttpRequestArgs {
    var url: String = ""
    var method: String = "GET"
    var headers: Map<String, String> = emptyMap()
    var body: String? = null
    var timeoutMs: Int = 8000
    var direct: Boolean = false
}

@InvokeArg
class OpenUrlArgs {
    var url: String = ""
}

@InvokeArg
class HapticArgs {
    var kind: String = "light"
}

@InvokeArg
class TcpPingArgs {
    var host: String = ""
    var port: Int = 443
    var timeoutMs: Int = 3000
}

@InvokeArg
class UpdateDownloadArgs {
    var url: String = ""
    var sha256: String = ""
    var version: String = ""
    var auto: Boolean = true
}

@InvokeArg
class UpdateAutoArgs {
    var enabled: Boolean = false
}

@InvokeArg
class UpdateInstallArgs {
    var reconnect: Boolean = false
}

/**
 * Tauri commands for Android. Names and JSON shapes match the iOS plugin and
 * the desktop implementation, so the Rust side can forward 1:1.
 */
@TauriPlugin
class VpnPlugin(private val activity: Activity) : Plugin(activity) {

    private val io = Executors.newCachedThreadPool { r -> Thread(r, "umbra-plugin").apply { isDaemon = true } }
    private val main = Handler(Looper.getMainLooper())

    companion object {
        private const val CONNECT_TIMEOUT_MS = 25_000L
        private const val DISCONNECT_TIMEOUT_MS = 6_000L
        private const val MAX_BODY = 1 shl 20
    }

    override fun load(webView: WebView) {
        super.load(webView)
        // Self-updates install while Umbra is in the background, so follow whether it's on screen
        AppUpdates.watch(activity)
        main.post {
            if (UmbraVpnService.instance == null) ExitLocation(activity.applicationContext).close()
        }
    }

    /* ------------------------------------------------------------------ */

    @Command
    fun mockLocation(invoke: Invoke) {
        val args = invoke.getArgs()
        val point = args.optJSONArray("point")
        val since = if (point == null || args.isNull("since")) null else args.getLong("since")
        main.post {
            val status = UmbraVpnService.instance?.exitLocation?.apply(
                since, point?.optDouble(0) ?: Double.NaN, point?.optDouble(1) ?: Double.NaN
            ) ?: "off"
            invoke.resolve(JSObject().apply { put("status", status) })
        }
    }

    @Command
    fun diagnostics(invoke: Invoke) {
        val args = invoke.getArgs()
        val since = if (args.isNull("start")) null else args.getLong("start")
        Diagnostics.init(activity)
        Diagnostics.snapshot(since) { data ->
            if (data == null) invoke.reject("Could not access service diagnostics")
            else invoke.resolve(JSObject().apply { put("events", data) })
        }
    }

    @Command
    fun capabilities(invoke: Invoke) {
        val ret = JSObject()
        ret.put("platform", "android")
        ret.put("nativeRecovery", true)
        ret.put("mobile", true)
        ret.put("modes", JSArray().apply { put("tun") })
        ret.put("coreVersion", try { Xraybridge.version() } catch (_: Throwable) { JSONObject.NULL })
        invoke.resolve(ret)
    }

    @Command
    fun connect(invoke: Invoke) {
        val args = invoke.parseArgs(ConnectArgs::class.java)
        if (args.config.isBlank()) {
            invoke.reject("No configuration was provided")
            return
        }
        val permission = VpnService.prepare(activity)
        if (permission != null) {
            // Shows Android's "umbra wants to set up a VPN connection" dialog
            startActivityForResult(invoke, permission, "onVpnPermission")
        } else {
            startTunnel(invoke, args)
        }
    }

    @ActivityCallback
    fun onVpnPermission(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) {
            startTunnel(invoke, invoke.parseArgs(ConnectArgs::class.java))
        } else {
            VpnState.set(VpnState.Phase.DISCONNECTED)
            invoke.reject("VPN permission denied")
        }
    }

    private fun startTunnel(invoke: Invoke, args: ConnectArgs) {
        awaitPhase(
            invoke,
            CONNECT_TIMEOUT_MS,
            onTimeout = { invoke.reject("Timed out while starting the VPN") },
        ) { phase, error ->
            when (phase) {
                VpnState.Phase.CONNECTED -> { invoke.resolve(JSObject()); true }
                VpnState.Phase.ERROR -> { invoke.reject(error ?: "The VPN failed to start"); true }
                VpnState.Phase.DISCONNECTED -> { invoke.reject(error ?: "The VPN stopped while starting"); true }
                else -> false
            }
        }
        val intent = Intent(activity, UmbraVpnService::class.java)
            .setAction(UmbraVpnService.ACTION_START)
            .putExtra(UmbraVpnService.EXTRA_CONFIG, args.config)
            .putExtra(UmbraVpnService.EXTRA_SESSION, args.sessionName)
            .putStringArrayListExtra(UmbraVpnService.EXTRA_EXCLUDED, ArrayList(args.excludedApps))
        try {
            // The app is in the foreground here, so a plain startService is allowed;
            // the service promotes itself to foreground right away.
            activity.startService(intent)
        } catch (e: Exception) {
            VpnState.set(VpnState.Phase.ERROR, e.message ?: "Could not start the VPN service")
        }
    }

    /** The phone's launchable apps (not Umbra itself), by name, to choose ones that skip the VPN */
    @Command
    fun installedApps(invoke: Invoke) {
        io.execute {
            try {
                val pm = activity.packageManager
                val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                val activities = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.queryIntentActivities(launcher, PackageManager.ResolveInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION") pm.queryIntentActivities(launcher, 0)
                }
                val apps = activities
                    .mapNotNull {
                        // One app with a broken label mustn't cost the whole list
                        val pkg = it.activityInfo?.packageName ?: return@mapNotNull null
                        pkg to (try { it.loadLabel(pm).toString() } catch (_: Exception) { pkg })
                    }
                    .filter { (pkg, _) -> pkg != activity.packageName }
                    .distinctBy { it.first }
                    .sortedBy { it.second.lowercase() }
                val list = JSArray()
                for ((pkg, name) in apps) list.put(JSObject().apply { put("id", pkg); put("name", name) })
                invoke.resolve(JSObject().apply { put("apps", list) })
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Couldn't list the apps on this phone")
            }
        }
    }

    @Command
    fun disconnect(invoke: Invoke) {
        val phase = VpnState.phase
        if (phase == VpnState.Phase.DISCONNECTED || phase == VpnState.Phase.ERROR) {
            VpnState.set(VpnState.Phase.DISCONNECTED)
            invoke.resolve(JSObject())
            return
        }
        awaitPhase(
            invoke,
            DISCONNECT_TIMEOUT_MS,
            onTimeout = { invoke.resolve(JSObject()) },
        ) { p, _ ->
            if (p == VpnState.Phase.DISCONNECTED || p == VpnState.Phase.ERROR) {
                invoke.resolve(JSObject()); true
            } else false
        }
        try {
            activity.startService(Intent(activity, UmbraVpnService::class.java).setAction(UmbraVpnService.ACTION_STOP))
        } catch (e: Exception) {
            try { Xraybridge.stop() } catch (_: Exception) {}
            VpnState.set(VpnState.Phase.DISCONNECTED)
        }
    }

    @Command
    fun status(invoke: Invoke) {
        val ret = JSObject()
        ret.put("state", VpnState.phase.wire)
        ret.put("error", VpnState.error ?: JSONObject.NULL)
        ret.put("since", VpnState.since ?: JSONObject.NULL)
        invoke.resolve(ret)
    }

    @Command
    fun metrics(invoke: Invoke) {
        io.execute {
            val json = try { Xraybridge.queryMetrics() } catch (_: Throwable) { "" }
            val ret = JSObject()
            ret.put("json", if (json.isNullOrEmpty()) JSONObject.NULL else json)
            invoke.resolve(ret)
        }
    }

    @Command
    fun measureDelay(invoke: Invoke) {
        val args = invoke.parseArgs(DelayArgs::class.java)
        io.execute {
            val monitor = UmbraVpnService.instance?.recovery
            val ms = try {
                if (args.fresh) Xraybridge.resetDelayProbe()
                Xraybridge.measureDelay(args.url, args.timeoutMs.toLong())
            } catch (_: Throwable) { -1L }
            monitor?.observed(ms >= 0)
            invoke.resolve(JSObject().apply { put("delayMs", ms) })
        }
    }

    @Command
    fun httpGet(invoke: Invoke) {
        val args = invoke.parseArgs(HttpGetArgs::class.java)
        io.execute {
            try {
                if (!args.direct && Xraybridge.isRunning()) {
                    val raw = Xraybridge.httpGet(args.url, args.timeoutMs.toLong())
                    val o = JSONObject(raw)
                    invoke.resolve(JSObject().apply {
                        put("status", o.optInt("status"))
                        put("body", o.optString("body"))
                    })
                } else if (!args.direct && (args.url == "https://ipwho.is/" || args.url == "https://api.ip.sb/geoip")) {
                    // Don't substitute the phone's real network for an exit lookup during recovery.
                    invoke.reject("The VPN is reconnecting")
                } else {
                    invoke.resolve(directGet(args.url, args.timeoutMs))
                }
            } catch (e: Throwable) {
                invoke.reject(e.message ?: "Request failed")
            }
        }
    }

    /** Any request (the account API), through the tunnel while it's up unless `direct` */
    @Command
    fun httpRequest(invoke: Invoke) {
        val args = invoke.parseArgs(HttpRequestArgs::class.java)
        io.execute {
            try {
                if (!args.direct && Xraybridge.isRunning()) {
                    val req = JSONObject().apply {
                        put("url", args.url)
                        put("method", args.method)
                        put("headers", JSONObject(args.headers))
                        if (args.body != null) put("body", args.body)
                    }
                    val o = JSONObject(Xraybridge.httpRequest(req.toString(), args.timeoutMs.toLong()))
                    invoke.resolve(JSObject().apply {
                        put("status", o.optInt("status"))
                        put("body", o.optString("body"))
                    })
                } else {
                    invoke.resolve(directRequest(args.url, args.method, args.headers, args.body, args.timeoutMs))
                }
            } catch (e: Throwable) {
                invoke.reject(e.message ?: "Request failed")
            }
        }
    }

    /** Opens a web page (the checkout) in the browser; https only */
    @Command
    fun openUrl(invoke: Invoke) {
        val url = invoke.parseArgs(OpenUrlArgs::class.java).url
        val allowed = url.none { it.isWhitespace() || it.isISOControl() } &&
            (url.startsWith("https://") || url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:"))
        if (!allowed) {
            invoke.reject("Only https links can be opened")
            return
        }
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Couldn't open the browser")
        }
    }

    @Command
    fun tcpPing(invoke: Invoke) {
        val args = invoke.parseArgs(TcpPingArgs::class.java)
        io.execute {
            var ms = -1L
            try {
                Socket().use { s ->
                    // While connected, keep the probe outside the tunnel so it measures the real path
                    UmbraVpnService.instance?.protect(s)
                    val start = System.nanoTime()
                    s.connect(InetSocketAddress(args.host, args.port), args.timeoutMs)
                    ms = (System.nanoTime() - start) / 1_000_000
                }
            } catch (_: Exception) {
                ms = -1
            }
            invoke.resolve(JSObject().apply { put("delayMs", ms) })
        }
    }

    @Command
    fun logs(invoke: Invoke) {
        val text = try { Xraybridge.recentLogs() } catch (_: Throwable) { "" }
        val lines = JSArray()
        text.split('\n').filter { it.isNotBlank() }.forEach { lines.put(it) }
        invoke.resolve(JSObject().apply { put("lines", lines) })
    }

    /**
     * Haptic feedback through the view, so it follows the phone's own
     * "touch feedback" setting and needs no vibrate permission.
     */
    @Command
    fun haptic(invoke: Invoke) {
        val effect = hapticEffect(invoke.parseArgs(HapticArgs::class.java).kind)
        activity.runOnUiThread {
            // A response can arrive after the screen has locked or another app has focus.
            val view = activity.window?.peekDecorView() ?: return@runOnUiThread
            if (view.isShown && view.hasWindowFocus()) {
                // No force flags, vibrator permission or second buzz if the OS declines.
                runCatching { ViewCompat.performHapticFeedback(view, effect) }
            }
        }
        invoke.resolve()
    }

    /* ------------------------------------------------------------------ */
    /* self-updates (see AppUpdates)                                       */
    /* ------------------------------------------------------------------ */

    @Command
    fun updateAuto(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateAutoArgs::class.java)
        AppUpdates.setAutomatic(activity.applicationContext, args.enabled)
        invoke.resolve(JSObject())
    }

    /** What's staged, download progress, a failed install, and whether we're on Wi-Fi */
    @Command
    fun updateStatus(invoke: Invoke) {
        io.execute {
            val ctx = activity.applicationContext
            try {
                AppUpdates.dropIfInstalled(ctx)
                invoke.resolve(JSObject().apply {
                    put("installed", AppUpdates.installedVersion(ctx))
                    put("staged", AppUpdates.staged(ctx)?.version ?: JSONObject.NULL)
                    put("progress", AppUpdates.progress ?: JSONObject.NULL)
                    put("error", AppUpdates.takeError(ctx) ?: JSONObject.NULL)
                    put("unmetered", AppUpdates.unmetered(ctx))
                })
            } catch (e: Throwable) {
                invoke.reject(e.message ?: "Couldn't read the update state")
            }
        }
    }

    @Command
    fun updateDownload(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateDownloadArgs::class.java)
        io.execute {
            try {
                AppUpdates.download(activity.applicationContext, args.url, args.sha256, args.version, args.auto)
                invoke.resolve(JSObject().apply { put("version", args.version) })
            } catch (e: Throwable) {
                invoke.reject(e.message ?: "The download failed")
            }
        }
    }

    @Command
    fun updateInstall(invoke: Invoke) {
        val args = invoke.parseArgs(UpdateInstallArgs::class.java)
        io.execute {
            try {
                if (AppUpdates.install(activity.applicationContext, args.reconnect)) {
                    invoke.resolve(JSObject())
                } else {
                    invoke.reject("No verified update is ready")
                }
            } catch (e: Throwable) {
                invoke.reject(e.message ?: "Couldn't start the update")
            }
        }
    }

    /* ------------------------------------------------------------------ */

    /**
     * Waits for VpnState to reach a phase that [decide] handles (returns true),
     * or calls [onTimeout]. Exactly one of them settles the invoke.
     */
    private fun awaitPhase(
        invoke: Invoke,
        timeoutMs: Long,
        onTimeout: () -> Unit,
        decide: (VpnState.Phase, String?) -> Boolean,
    ) {
        val lock = Any()
        var settled = false
        lateinit var listener: VpnState.Listener
        val timeout = Runnable {
            synchronized(lock) {
                if (settled) return@Runnable
                settled = true
            }
            VpnState.removeListener(listener)
            onTimeout()
        }
        listener = VpnState.Listener { phase, error ->
            synchronized(lock) {
                if (settled) return@Listener
                // decide() resolves/rejects the invoke when it returns true
                if (!decide(phase, error)) return@Listener
                settled = true
            }
            VpnState.removeListener(listener)
            main.removeCallbacks(timeout)
        }
        VpnState.addListener(listener)
        main.postDelayed(timeout, timeoutMs)
    }

    private fun directGet(url: String, timeoutMs: Int): JSObject = directRequest(url, "GET", emptyMap(), null, timeoutMs)

    private fun directRequest(url: String, method: String, headers: Map<String, String>, body: String?, timeoutMs: Int): JSObject {
        val m = method.uppercase()
        // HttpURLConnection has no PATCH, and the app doesn't need it
        require(m in setOf("GET", "POST", "PUT", "DELETE")) { "Method $m not supported" }
        // Web addresses only (never file:, jar:, content: …)
        val target = URL(url)
        require(target.protocol == "https" || target.protocol == "http") { "Only http and https addresses can be requested" }
        val conn = target.openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = timeoutMs
            conn.readTimeout = timeoutMs
            // Only a plain GET follows redirects: a request with a body (signing in sends the
            // account number) is never sent on to wherever a redirect points
            conn.instanceFollowRedirects = m == "GET" && body == null
            conn.requestMethod = m
            conn.setRequestProperty("User-Agent", "umbra")
            headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            if (body != null) {
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            val out = ByteArrayOutputStream()
            stream?.use { input ->
                val buf = ByteArray(16 * 1024)
                while (out.size() < MAX_BODY) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, minOf(n, MAX_BODY - out.size()))
                }
            }
            return JSObject().apply {
                put("status", status)
                put("body", out.toString("UTF-8"))
            }
        } finally {
            conn.disconnect()
        }
    }
}

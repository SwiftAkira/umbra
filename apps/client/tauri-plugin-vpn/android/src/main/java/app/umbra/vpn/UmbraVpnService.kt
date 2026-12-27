package app.umbra.vpn

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.io.File
import java.util.concurrent.Executors
import xraybridge.SocketProtector
import xraybridge.Xraybridge

/**
 * The actual VPN. Android routes every app's traffic into the TUN interface
 * created here; Xray (embedded through xraybridge) reads packets from the
 * TUN file descriptor and sends them to the server.
 *
 * Xray's own sockets are exempted with [VpnService.protect] through the
 * [SocketProtector] callback, so the app itself does NOT need to be excluded
 * from the VPN (and its WebView traffic is protected too).
 */
class UmbraVpnService : VpnService() {

    companion object {
        private const val TAG = "umbra"
        const val ACTION_START = "app.umbra.vpn.START"
        const val ACTION_STOP = "app.umbra.vpn.STOP"
        const val EXTRA_CONFIG = "config"
        const val EXTRA_SESSION = "sessionName"
        const val EXTRA_EXCLUDED = "excludedApps"

        private const val CHANNEL_ID = "umbra_tunnel"
        private const val NOTIFICATION_ID = 0x0c11

        private const val MTU = 1500
        private const val ADDRESS_V4 = "172.19.0.1"
        private const val ADDRESS_V6 = "fdfe:dcba:9876::1"
        /** A virtual DNS server inside the tunnel; Xray answers every port-53 query itself. */
        private const val DNS_V4 = "172.19.0.2"

        /** The running service, used by the plugin to protect its own probe sockets. */
        @Volatile
        var instance: UmbraVpnService? = null
            private set

        private fun lastConfigFile(ctx: Context) = File(ctx.filesDir, "umbra-last-config.json")
        private fun lastSessionFile(ctx: Context) = File(ctx.filesDir, "umbra-last-session.txt")
        private fun lastExcludedFile(ctx: Context) = File(ctx.filesDir, "umbra-last-excluded.txt")
    }

    private val lastTunnel by lazy { getSharedPreferences("umbra-last-tunnel", Context.MODE_PRIVATE) }

    /** One thread so start/stop requests are handled strictly in order. */
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "umbra-vpn") }
    private var tun: ParcelFileDescriptor? = null
    @Volatile internal var recovery: LinkRecovery? = null
        private set

    private fun stopRecovery() {
        val old = recovery
        recovery = null
        old?.close()
    }

    private val protector = object : SocketProtector {
        override fun protect(fd: Long): Boolean = this@UmbraVpnService.protect(fd.toInt())
    }

    lateinit var exitLocation: ExitLocation
        private set

    override fun onCreate() {
        super.onCreate()
        exitLocation = ExitLocation(this)
        instance = this
        Diagnostics.init(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopRecovery()
                VpnState.set(VpnState.Phase.DISCONNECTING)
                worker.execute { shutdown(null) }
                return START_NOT_STICKY
            }
            ACTION_START -> {
                val config = intent.getStringExtra(EXTRA_CONFIG)
                val session = intent.getStringExtra(EXTRA_SESSION) ?: "umbra"
                val excluded = intent.getStringArrayListExtra(EXTRA_EXCLUDED)?.toList() ?: emptyList()
                if (config.isNullOrEmpty()) {
                    VpnState.set(VpnState.Phase.ERROR, "No configuration was provided")
                    stopSelf()
                    return START_NOT_STICKY
                }
                begin(config, session, excluded)
            }
            else -> {
                // Started by the system: "Always-on VPN", or a restart after the process was killed.
                // The three legacy files are only used until the first successful start after upgrading.
                val saved = lastTunnel.all
                val config = saved["config"] as? String ?: lastConfigFile(this).takeIf { it.exists() }?.readText()
                if (config.isNullOrEmpty()) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                val session = saved["session"] as? String ?: lastSessionFile(this).takeIf { it.exists() }?.readText() ?: "umbra"
                val excluded = (saved["excluded"] as? Set<*>)?.filterIsInstance<String>()
                    ?: lastExcludedFile(this).takeIf { it.exists() }?.readLines()?.filter { it.isNotBlank() } ?: emptyList()
                Diagnostics.event(ServiceEvent.SERVICE_RESUME)
                begin(config, session, excluded)
            }
        }
        return START_STICKY
    }

    private fun begin(config: String, session: String, excluded: List<String>) {
        stopRecovery()
        VpnState.set(VpnState.Phase.CONNECTING)
        goForeground(session, "Connecting…")
        worker.execute {
            try {
                val warning = startTunnel(config, session, excluded)
                saveLast(config, session, excluded)
                goForeground(session, warning ?: "Protected")
                VpnState.set(VpnState.Phase.CONNECTED)
                Diagnostics.event(ServiceEvent.SERVICE_UP)
                // A sign-up tunnel deliberately cannot reach the probe hosts.
                if (session != "Umbra · sign-up") startRecovery(config, session, warning)
                Log.i(TAG, "tunnel up (Xray ${Xraybridge.version()})")
            } catch (e: Throwable) {
                Diagnostics.event(ServiceEvent.SERVICE_FAILED)
                Log.e(TAG, "failed to start tunnel", e)
                shutdown(e.message ?: e.toString())
            }
        }
    }

    private fun startRecovery(config: String, session: String, warning: String?) {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val monitor = LinkRecovery(cm, status = { owner, healthy ->
                worker.execute {
                    if (recovery === owner) goForeground(session, warning ?: if (healthy) "Protected" else "Server not answering")
                }
            }) { owner, id ->
                worker.execute {
                    if (recovery === owner && owner.shouldRestart(id)) {
                        repair(owner, config, session, warning)
                    }
                }
            }
            recovery = monitor
            monitor.start()
        } catch (e: RuntimeException) {
            // A vendor restricting network callbacks mustn't bring down a working VPN.
            stopRecovery()
            Log.w(TAG, "Link monitoring unavailable", e)
        }
    }

    // Xray reads a duplicate of this descriptor. Keep Android's original
    // open throughout the repair, including the routes and all app exclusions.
    private fun repair(owner: LinkRecovery, config: String, session: String, warning: String?) {
        val fd = tun ?: return
        try {
            val assets = GeoAssets.ensure(this)
            if (owner !== recovery || VpnService.prepare(this) != null) return
            Diagnostics.event(ServiceEvent.RESTART)
            goForeground(session, "Reconnecting…")
            Xraybridge.start(config, assets.absolutePath, fd.fd.toLong(), protector)
            if (owner === recovery) {
                goForeground(session, warning ?: "Checking connection…")
                Diagnostics.event(ServiceEvent.RESTARTED)
                Log.i(TAG, "restarted core on existing VPN interface")
            }
        } catch (e: Exception) {
            if (owner === recovery) {
                Diagnostics.event(ServiceEvent.RESTART_FAILED)
                Log.e(TAG, "VPN repair failed", e)
                shutdown(e.message ?: "Couldn't reconnect")
            }
        }
    }

    private fun startTunnel(config: String, session: String, excluded: List<String>): String? {
        // A previous session may still be running (reconnect with new settings)
        stopCore()

        val assets = GeoAssets.ensure(this)
        val builder = Builder()
            .setSession(session)
            .setMtu(MTU)
            .addAddress(ADDRESS_V4, 30)
            .addAddress(ADDRESS_V6, 126)
            .addRoute("0.0.0.0", 0)
            .addRoute("::", 0)
            .addDnsServer(DNS_V4)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) builder.setMetered(false)
        // Apps the user lets skip the VPN: Android sends their traffic straight out, outside the
        // tunnel. Android itself passes over one that has been uninstalled since (and needs no
        // package visibility for this); Umbra itself never skips it.
        var warning = if (excluded.isNotEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && isLockdownEnabled)
            "Android blocks apps that skip the VPN" else null
        for (app in excluded.toSet()) {
            if (app.isBlank() || app == packageName) continue
            try {
                builder.addDisallowedApplication(app)
            } catch (e: Exception) {
                // Whatever goes wrong with one app must not keep the VPN from starting
                warning = "Some VPN exclusions couldn't be applied"
                Log.w(TAG, "couldn't exclude $app: ${e.message}")
            }
        }
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
            builder.setConfigureIntent(
                PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            )
        }

        val pfd = builder.establish()
            ?: throw IllegalStateException("VPN permission denied or revoked")
        tun = pfd
        try {
            // Xray dup()s the descriptor; we keep ours open until shutdown.
            Xraybridge.start(config, assets.absolutePath, pfd.fd.toLong(), protector)
        } catch (e: Exception) {
            closeTun()
            throw IllegalStateException(e.message ?: "Xray failed to start", e)
        }
        return warning
    }

    private fun stopCore() {
        stopRecovery()
        try {
            Xraybridge.stop()
        } catch (e: Exception) {
            Log.w(TAG, "stop core: ${e.message}")
        }
        closeTun()
    }

    private fun closeTun() {
        try {
            tun?.close()
        } catch (_: Exception) {
        }
        tun = null
    }

    /** Stops everything. [error] == null means a normal, user-requested stop. */
    private fun shutdown(error: String?) {
        stopCore()
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        if (error == null) VpnState.set(VpnState.Phase.DISCONNECTED)
        else VpnState.set(VpnState.Phase.ERROR, error)
        stopSelf()
    }

    /** The user turned the VPN off in system settings, or another VPN app took over. */
    override fun onRevoke() {
        Diagnostics.event(ServiceEvent.REVOKED)
        stopRecovery()
        VpnState.set(VpnState.Phase.DISCONNECTING)
        worker.execute { shutdown(null) }
    }

    override fun onDestroy() {
        Diagnostics.event(ServiceEvent.SERVICE_STOP)
        stopRecovery()
        exitLocation.close()
        instance = null
        if (Xraybridge.isRunning() || tun != null) {
            stopCore()
            if (VpnState.phase != VpnState.Phase.ERROR) VpnState.set(VpnState.Phase.DISCONNECTED)
        }
        worker.shutdown()
        super.onDestroy()
    }

    private fun saveLast(config: String, session: String, excluded: List<String>) {
        try {
            // Commit one matching snapshot on the worker, only after Xray accepted it.
            if (lastTunnel.edit().putString("config", config).putString("session", session)
                    .putStringSet("excluded", excluded.toSet()).commit()) {
                lastConfigFile(this).delete()
                lastSessionFile(this).delete()
                lastExcludedFile(this).delete()
            } else {
                Log.w(TAG, "could not persist the last tunnel")
            }
        } catch (e: Exception) {
            Log.w(TAG, "could not save last config: ${e.message}")
        }
    }

    /* ------------------------------------------------------------------ */
    /* notification                                                        */
    /* ------------------------------------------------------------------ */

    private fun goForeground(session: String, title: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "VPN status", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shows while umbra is protecting your connection"
                    setShowBadge(false)
                }
            )
        }
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 1, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val stop = PendingIntent.getService(
            this, 2,
            Intent(this, UmbraVpnService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_umbra_vpn)
            .setContentTitle(title)
            .setContentText(session)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(open)
            .addAction(0, "Disconnect", stop)
            .build()
        try {
            val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED else 0
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
        } catch (e: Exception) {
            // A VPN keeps running without the notification (the system shows the key icon),
            // so a refused foreground request is not fatal.
            Log.w(TAG, "startForeground refused: ${e.message}")
        }
    }
}

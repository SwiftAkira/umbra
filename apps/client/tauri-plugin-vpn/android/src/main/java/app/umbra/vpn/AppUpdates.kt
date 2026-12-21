package app.umbra.vpn

import android.app.Activity
import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Collections
import java.util.WeakHashMap

/**
 * Android self-updates, the way Wave does them. The app downloads the new APK
 * (HTTPS only, kept only when its SHA-256 matches the release's feed) and hands
 * it to Android's PackageInstaller. Android itself also checks that it is signed
 * with the same key as the installed app.
 *
 * Installing ends the app, and with it the VPN, so it never happens while
 * connected: either 5 minutes after you leave Umbra while disconnected (quietly
 * on Android 12+ once Umbra installed itself before), or when you tap
 * "Update ready". After an update you started while connected, the VPN comes
 * back by itself with the last configuration.
 */
object AppUpdates {
    private const val TAG = "UmbraUpdates"
    private const val PREFS = "umbra-updates"
    const val ACTION_INSTALL_DUE = "app.umbra.vpn.UPDATE_INSTALL_DUE"
    const val ACTION_STATUS = "app.umbra.vpn.UPDATE_STATUS"
    private const val BACKGROUND_DELAY_MS = 5 * 60_000L
    private val SHA256 = Regex("^[0-9a-f]{64}$")
    /** No update is anywhere near this big: stop a download that would fill the phone */
    private const val MAX_APK_BYTES = 300L * 1024 * 1024

    /** Download progress 0..1 while a download runs, else null */
    @Volatile var progress: Double? = null
        private set

    private val visibleActivities: MutableSet<Activity> = Collections.newSetFromMap(WeakHashMap())
    @Volatile private var watching = false

    val visible: Boolean get() = synchronized(visibleActivities) { visibleActivities.isNotEmpty() }

    class Staged(val version: String, val sha256: String, val file: File, val auto: Boolean)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun dir(ctx: Context) = File(ctx.filesDir, "updates").apply { mkdirs() }
    private fun apk(ctx: Context) = File(dir(ctx), "Umbra-update.apk")

    // Separate from the staged file: a download finishing after the user
    // disables automatic updates must not overwrite the current preference.
    private fun settings(ctx: Context) = ctx.getSharedPreferences("umbra-update-settings", Context.MODE_PRIVATE)

    fun setAutomatic(ctx: Context, enabled: Boolean) {
        settings(ctx).edit().putBoolean("automatic", enabled).apply()
        if (!enabled) cancel(ctx)
    }

    fun staged(ctx: Context): Staged? {
        val p = prefs(ctx)
        val version = p.getString("version", null) ?: return null
        val sha = p.getString("sha256", null) ?: return null
        val f = apk(ctx).takeIf { it.isFile } ?: return null
        return Staged(version, sha, f, settings(ctx).getBoolean("automatic", p.getBoolean("auto", false)))
    }

    /** The last install that failed or was cancelled, once; null if none */
    fun takeError(ctx: Context): String? {
        val p = prefs(ctx)
        val e = p.getString("error", null) ?: return null
        p.edit().remove("error").apply()
        return e
    }

    fun installedVersion(ctx: Context): String = try {
        ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "0"
    } catch (_: Exception) {
        "0"
    }

    /** Forgets a staged update that is already installed (or older) */
    fun dropIfInstalled(ctx: Context) {
        val s = staged(ctx) ?: return
        if (!isNewer(s.version, installedVersion(ctx))) clear(ctx)
    }

    private fun clear(ctx: Context) {
        val reconnect = prefs(ctx).getBoolean("reconnect", false)
        prefs(ctx).edit().clear().putBoolean("reconnect", reconnect).apply()
        dir(ctx).listFiles()?.forEach { it.delete() }
        cancel(ctx)
    }

    /** True when [a] is a higher version than [b] ("0.1.10" > "0.1.9") */
    fun isNewer(a: String, b: String): Boolean {
        val x = a.trim().removePrefix("v").split('.', '-', '+').map { it.toIntOrNull() ?: 0 }
        val y = b.trim().removePrefix("v").split('.', '-', '+').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return false
    }

    /**
     * Wi-Fi or Ethernet underneath (the VPN's own network says nothing about that).
     * Like Wave, updates only download by themselves there.
     */
    @Suppress("DEPRECATION")
    fun unmetered(ctx: Context): Boolean {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return false
        return cm.allNetworks.any { n ->
            val c = cm.getNetworkCapabilities(n) ?: return@any false
            !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
        }
    }

    fun vpnUp(): Boolean =
        UmbraVpnService.instance != null || VpnState.phase.let {
            it == VpnState.Phase.CONNECTED || it == VpnState.Phase.CONNECTING || it == VpnState.Phase.DISCONNECTING
        }

    /* ------------------------------------------------------------------ */
    /* download                                                            */
    /* ------------------------------------------------------------------ */

    /** Downloads [url] into the app's own folder and keeps it only if its SHA-256 is [sha256]. */
    fun download(ctx: Context, url: String, sha256: String, version: String, auto: Boolean) {
        val want = sha256.trim().lowercase()
        require(url.startsWith("https://")) { "Updates are only downloaded over HTTPS" }
        require(SHA256.matches(want)) { "The update feed has no valid checksum" }
        staged(ctx)?.let {
            if (it.version == version && it.sha256 == want && sha256Of(it.file) == want) {
                prefs(ctx).edit().putBoolean("auto", auto).apply()
                return
            }
        }
        clear(ctx)
        val part = File(dir(ctx), "Umbra-update.apk.part")
        val md = MessageDigest.getInstance("SHA-256")
        progress = 0.0
        try {
            val conn = URL(url).openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = 20_000
                conn.readTimeout = 30_000
                conn.instanceFollowRedirects = true // never from https to http
                conn.setRequestProperty("User-Agent", "umbra")
                val code = conn.responseCode
                if (code != 200) throw IllegalStateException("Download failed (HTTP $code)")
                if (conn.url.protocol != "https") throw IllegalStateException("Download left HTTPS")
                val total = conn.contentLengthLong
                var got = 0L
                conn.inputStream.use { input ->
                    part.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            got += n
                            if (got > MAX_APK_BYTES) throw IllegalStateException("The download is too big to be an update")
                            out.write(buf, 0, n)
                            md.update(buf, 0, n)
                            if (total > 0) progress = got.toDouble() / total
                        }
                    }
                }
            } finally {
                conn.disconnect()
            }
            val have = md.digest().joinToString("") { "%02x".format(it) }
            if (have != want) throw IllegalStateException("The download doesn't match its checksum")
            if (!part.renameTo(apk(ctx))) throw IllegalStateException("Couldn't keep the download")
            prefs(ctx).edit()
                .putString("version", version)
                .putString("sha256", want)
                .putBoolean("auto", auto)
                .apply()
        } finally {
            part.delete()
            progress = null
        }
    }

    private fun sha256Of(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        FileInputStream(f).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    /* ------------------------------------------------------------------ */
    /* install                                                             */
    /* ------------------------------------------------------------------ */

    /**
     * Hands the staged APK to Android. [reconnect]: the VPN was on, so start it
     * again once the new version is in. False if no verified update is staged.
     */
    fun install(ctx: Context, reconnect: Boolean, background: Boolean = false): Boolean {
        val s = staged(ctx) ?: return false
        if (sha256Of(s.file) != s.sha256) {
            clear(ctx)
            return false
        }
        if (background && (staged(ctx)?.auto != true || visible || vpnUp())) return false
        prefs(ctx).edit().putBoolean("reconnect", reconnect).apply()
        val installer = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(ctx.packageName)
            setSize(s.file.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("umbra.apk", 0, s.file.length()).use { out ->
                    FileInputStream(s.file).use { it.copyTo(out, 64 * 1024) }
                    session.fsync(out)
                }
                // The installer fills in the result, so this one has to be mutable
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                val status = Intent(ctx, UpdateReceiver::class.java).setAction(ACTION_STATUS).setPackage(ctx.packageName)
                session.commit(PendingIntent.getBroadcast(ctx, id, status, flags).intentSender)
            }
        } catch (e: Exception) {
            try { installer.abandonSession(id) } catch (_: Exception) {}
            prefs(ctx).edit().putBoolean("reconnect", false).apply()
            throw e
        }
        return true
    }

    /** Could Android install it now without asking (Android 12+, and Umbra installed itself before)? */
    private fun canInstallQuietly(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
        if (!ctx.packageManager.canRequestPackageInstalls()) return false
        return try {
            ctx.packageManager.getInstallSourceInfo(ctx.packageName).installingPackageName == ctx.packageName
        } catch (_: Exception) {
            false
        }
    }

    internal fun onInstallDue(ctx: Context) {
        val s = staged(ctx) ?: return
        if (!s.auto || visible || vpnUp() || !canInstallQuietly(ctx)) return
        try {
            install(ctx, reconnect = false, background = true)
        } catch (e: Exception) {
            Log.w(TAG, "background update failed: ${e.message}")
        }
    }

    internal fun onStatus(ctx: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                }
                // Android's "Update Umbra?" question, only while Umbra is on screen
                if (confirm != null && visible) {
                    try {
                        ctx.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        return
                    } catch (e: Exception) {
                        Log.w(TAG, "couldn't ask to install: ${e.message}")
                    }
                }
                failed(ctx, "Android needs you to confirm the update")
            }
            PackageInstaller.STATUS_SUCCESS -> Unit // the new version replaces this process
            else -> failed(ctx, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "The update wasn't installed")
        }
    }

    private fun failed(ctx: Context, message: String) {
        Log.w(TAG, "update not installed: $message")
        // The app reconnects (it disconnected for the update) when it sees the error
        prefs(ctx).edit().putString("error", message).putBoolean("reconnect", false).apply()
    }

    /** The new version is in: tidy up, and bring the VPN back if it was on */
    internal fun onUpdated(ctx: Context) {
        val reconnect = prefs(ctx).getBoolean("reconnect", false)
        prefs(ctx).edit().clear().apply()
        dir(ctx).listFiles()?.forEach { it.delete() }
        if (!reconnect || VpnService.prepare(ctx) != null) return
        try {
            // MY_PACKAGE_REPLACED may start a foreground service; without an action the
            // service reconnects with the last configuration (as for Always-on VPN)
            ContextCompat.startForegroundService(ctx, Intent(ctx, UmbraVpnService::class.java))
        } catch (e: Exception) {
            Log.w(TAG, "couldn't reconnect after the update: ${e.message}")
        }
    }

    /* ------------------------------------------------------------------ */
    /* "install 5 minutes after you leave Umbra"                           */
    /* ------------------------------------------------------------------ */

    /** Follows whether Umbra is on screen. Call once, from the plugin. */
    fun watch(activity: Activity) {
        synchronized(visibleActivities) { visibleActivities.add(activity) }
        if (watching) return
        watching = true
        activity.application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(a: Activity) {
                synchronized(visibleActivities) { visibleActivities.add(a) }
                cancel(a.applicationContext)
            }
            override fun onActivityResumed(a: Activity) {
                synchronized(visibleActivities) { visibleActivities.add(a) }
            }
            override fun onActivityStopped(a: Activity) {
                val none = synchronized(visibleActivities) {
                    visibleActivities.remove(a)
                    visibleActivities.isEmpty()
                }
                if (none) scheduleIfDue(a.applicationContext)
            }
            override fun onActivityDestroyed(a: Activity) {
                synchronized(visibleActivities) { visibleActivities.remove(a) }
            }
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
        })
    }

    private fun duePending(ctx: Context): PendingIntent = PendingIntent.getBroadcast(
        ctx,
        0,
        Intent(ctx, UpdateReceiver::class.java).setAction(ACTION_INSTALL_DUE).setPackage(ctx.packageName),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun scheduleIfDue(ctx: Context) {
        val s = staged(ctx) ?: return
        if (!s.auto || vpnUp() || !canInstallQuietly(ctx)) return
        val am = ctx.getSystemService(AlarmManager::class.java) ?: return
        am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + BACKGROUND_DELAY_MS, duePending(ctx))
    }

    private fun cancel(ctx: Context) {
        ctx.getSystemService(AlarmManager::class.java)?.cancel(duePending(ctx))
    }
}

/** Not exported: the alarm, the installer's answer and Android's "you were updated" */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            AppUpdates.ACTION_INSTALL_DUE -> {
                val done = goAsync()
                Thread {
                    try { AppUpdates.onInstallDue(ctx.applicationContext) } finally { done.finish() }
                }.start()
            }
            AppUpdates.ACTION_STATUS -> AppUpdates.onStatus(ctx.applicationContext, intent)
            Intent.ACTION_MY_PACKAGE_REPLACED -> AppUpdates.onUpdated(ctx.applicationContext)
        }
    }
}

package app.umbra.vpn

import android.content.Context
import java.io.File
import java.util.concurrent.Executors

/** The UI records its own samples. Keep only the VPN service's independent
 * observations here. No config, log lines, network IDs or exception text. */
internal enum class ServiceEvent {
    LINKS, WATCH_FAILED, SERVICE_RESUME, SERVICE_UP, SERVICE_FAILED, REVOKED, SERVICE_STOP,
    NATIVE_CHECK, NATIVE_BACKUP, NATIVE_ERROR, RESTART, RESTARTED, RESTART_FAILED
}

internal class ServiceRecording(private val file: File) {
    private var start: Long? = null
    private var incomplete = false

    // null reads a snapshot, zero removes it, positive starts a new recording.
    fun snapshot(since: Long?): String {
        if (since != null) {
            require(since >= 0)
            if (since == 0L) check(!file.exists() || file.delete())
            else file.writeText("$since\n")
            start = since
            incomplete = false
        }
        if (!file.exists()) return ""
        val data = file.readText()
        return if (incomplete || file.length() >= LIMIT) data + "partial\n" else data
    }

    fun record(time: Long, event: ServiceEvent, value: Long) {
        try {
            if (start == null) {
                start = if (file.exists()) file.bufferedReader().use { it.readLine()?.toLongOrNull() ?: 0L } else 0L
            }
            val since = start ?: return
            if (since <= 0 || time - since !in 0L until 86_400_000L || file.length() >= LIMIT) return
            file.appendText("$time ${event.name} $value\n")
        } catch (_: Exception) {
            incomplete = true
        }
    }

    private companion object { const val LIMIT = 256 * 1024 }
}

/** Serialized off the VPN worker. The service and plugin share one process. */
internal object Diagnostics {
    private val io = Executors.newSingleThreadExecutor()
    private var journal: ServiceRecording? = null
    @Volatile private var links: Int? = null

    fun init(context: Context) {
        val app = context.applicationContext
        io.execute {
            if (journal == null) runCatching { journal = ServiceRecording(File(app.noBackupFilesDir, "vpn-health-v1")) }
        }
    }

    fun event(kind: ServiceEvent, value: Long = 0) {
        val time = System.currentTimeMillis()
        io.execute { journal?.record(time, kind, value) }
    }

    fun networks(mask: Int?) {
        if (links == mask) return
        links = mask
        if (mask != null) event(ServiceEvent.LINKS, mask.toLong())
    }

    fun snapshot(since: Long?, done: (String?) -> Unit) {
        io.execute {
            val data = runCatching { journal?.snapshot(since) }.getOrNull()
            if (data != null && since != null && since > 0) links?.let { journal?.record(since, ServiceEvent.LINKS, it.toLong()) }
            done(data)
        }
    }
}

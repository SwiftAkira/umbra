package com.cnvpn.vpn

import android.content.Context
import android.os.Build
import android.util.Log
import java.io.File

/**
 * Xray needs geoip.dat / geosite.dat as real files. They ship inside the APK
 * under assets/xray/ (copied there by `pnpm fetch-core`) and are extracted to
 * filesDir/xray once per app install/update.
 */
object GeoAssets {
    private const val TAG = "cnvpn"
    private const val ASSET_DIR = "xray"
    private val FILES = listOf("geoip.dat", "geosite.dat")

    /** Returns the directory to pass to Xray as its asset location. */
    fun ensure(context: Context): File {
        val dir = File(context.filesDir, ASSET_DIR)
        if (!dir.exists()) dir.mkdirs()

        val stamp = File(dir, ".installed")
        val current = appUpdateTime(context).toString()
        val allPresent = FILES.all { File(dir, it).length() > 0 }
        if (allPresent && stamp.exists() && stamp.readText() == current) return dir

        for (name in FILES) {
            try {
                context.assets.open("$ASSET_DIR/$name").use { input ->
                    val tmp = File(dir, "$name.tmp")
                    tmp.outputStream().use { out -> input.copyTo(out, 256 * 1024) }
                    if (!tmp.renameTo(File(dir, name))) {
                        tmp.copyTo(File(dir, name), overwrite = true)
                        tmp.delete()
                    }
                }
            } catch (e: Exception) {
                // Missing geo files only break geosite:/geoip: rules; the core reports a clear error.
                Log.w(TAG, "could not extract $name: ${e.message}")
            }
        }
        stamp.writeText(current)
        return dir
    }

    @Suppress("DEPRECATION")
    private fun appUpdateTime(context: Context): Long = try {
        val pm = context.packageManager
        val info = if (Build.VERSION.SDK_INT >= 33) {
            pm.getPackageInfo(context.packageName, android.content.pm.PackageManager.PackageInfoFlags.of(0))
        } else {
            pm.getPackageInfo(context.packageName, 0)
        }
        info.lastUpdateTime
    } catch (_: Exception) {
        0L
    }
}

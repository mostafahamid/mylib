package com.buffy.library.nativeapp

import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private val extensions = setOf("mp4", "mkv", "webm", "m4v", "mov", "avi", "ts", "mka", "mp3", "srt", "zip", "m3u8", "mpd", "jpg", "webp")

val Source.extension: String? get() {
    val parsed = url.toHttpUrlOrNull() ?: return null
    val ext = parsed.pathSegments.last().trim().substringAfterLast('.', "").lowercase()
    return ext.takeIf { it in extensions } ?: parsed.queryParameter("format")?.lowercase()?.takeIf { it in extensions }
}

val Source.isStream get() = extension in setOf("m3u8", "mpd")
val Source.playable get() = extension !in setOf("srt", "zip", "jpg", "webp")

data class DownloadTarget(val title: String, val episode: Episode, val source: Source) {
    val displayName = listOfNotNull(title, episode.label.takeIf { episode.season != null }, source.label)
        .joinToString(" · ")

    fun fileName(stamp: Long): String {
        val safeName = displayName.replace(Regex("""[^\p{L}\p{N} _.-]"""), " ")
            .replace(Regex("""\s+"""), " ").trim().take(68)
        val suffix = source.extension?.let { ".$it" }.orEmpty()
        return "MyLip-$safeName-$stamp$suffix"
    }
}

internal fun Context.toast(text: String) {
    val app = applicationContext
    Handler(Looper.getMainLooper()).post {
        Toast.makeText(app, text, Toast.LENGTH_SHORT).show()
    }
}

internal fun Context.copyLink(source: Source) {
    val clip = ClipData.newPlainText(getString(R.string.app_name), source.url)
    getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    if (android.os.Build.VERSION.SDK_INT < 33) toast("لینک کپی شد")
}

enum class ExternalManager(val label: String, val packages: List<String>) {
    ADM("ADM", listOf("com.dv.adm", "com.dv.adm.pay", "com.dv.get", "com.dv.adm.old")),
    IDM("1DM", listOf("idm.internet.download.manager", "idm.internet.download.manager.plus", "idm.internet.download.manager.adm.lite"))
}

internal fun shareLink(url: String) = Intent(Intent.ACTION_SEND)
    .setType("text/plain").putExtra(Intent.EXTRA_TEXT, url)

internal fun Context.openLink(source: Source, manager: ExternalManager? = null): Boolean {
    val url = source.url
    val view = Intent(Intent.ACTION_VIEW, Uri.parse(url))
    val intents = if (manager == null) {
        listOf(Intent.createChooser(shareLink(url), "ارسال لینک به").apply {
            putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(view))
        })
    } else {
        manager.packages.flatMap { pkg ->
            listOf(shareLink(url).setPackage(pkg), Intent(view).setPackage(pkg))
        }
    }
    for (intent in intents) {
        try {
            startActivity(intent)
            return true
        } catch (_: android.content.ActivityNotFoundException) {
            // Different versions of a download manager accept different actions.
        } catch (_: SecurityException) {
            // Try the next public handler.
        }
    }
    toast(if (manager == null) "برنامهٔ سازگاری پیدا نشد" else manager.label + " در دسترس نیست؛ برنامهٔ دیگری را انتخاب کنید")
    return false
}

internal fun DownloadManager.enqueueFile(target: DownloadTarget): Long {
    val source = target.source
    require(source.url.toHttpUrlOrNull()?.isHttps == true && !source.isStream)
    val request = DownloadManager.Request(Uri.parse(source.url))
        .setTitle(target.displayName)
        .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, target.fileName(System.currentTimeMillis()))
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
    return enqueue(request)
}

internal data class Transfer(
    val id: Long, val title: String, val status: Int, val reason: Int, val bytes: Long, val total: Long
) {
    val done get() = status == DownloadManager.STATUS_SUCCESSFUL
    val failed get() = status == DownloadManager.STATUS_FAILED
    val active get() = !done && !failed
    val statusText get() = when (status) {
        DownloadManager.STATUS_SUCCESSFUL -> "دریافت شد"
        DownloadManager.STATUS_RUNNING -> "در حال دانلود"
        DownloadManager.STATUS_PAUSED -> "در انتظار ادامه"
        DownloadManager.STATUS_FAILED -> when (reason) {
            DownloadManager.ERROR_INSUFFICIENT_SPACE -> "فضای ذخیره‌سازی کافی نیست"
            in 400..599 -> "خطای سرور $reason"
            else -> "دانلود ناموفق"
        }
        else -> "در صف دانلود"
    }
}

internal fun DownloadManager.transfers(): List<Transfer> = buildList {
    query(DownloadManager.Query())
        ?.use { cursor ->
            fun number(column: String) = cursor.getLong(cursor.getColumnIndexOrThrow(column))
            while (cursor.moveToNext()) {
                add(Transfer(
                    number(DownloadManager.COLUMN_ID),
                    cursor.getString(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TITLE)).orEmpty(),
                    number(DownloadManager.COLUMN_STATUS).toInt(),
                    number(DownloadManager.COLUMN_REASON).toInt(),
                    number(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR),
                    number(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                ))
            }
        }
}

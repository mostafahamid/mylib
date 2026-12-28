package com.buffy.library.nativeapp

import android.content.Context
import com.google.gson.Gson
import com.google.gson.JsonParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.Locale
import java.util.concurrent.TimeUnit

internal fun previewUrl(raw: String?): String? {
    val url = raw?.toHttpUrlOrNull() ?: return null
    if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty()) return null
    val host = url.host
    if (listOf("youtube.com", "youtu.be", "googlevideo.com", "youtube-nocookie.com")
            .any { host == it || host.endsWith(".$it") }) return null
    return when (url.pathSegments.last().substringAfterLast('.', "").lowercase()) {
        "mp4", "webm", "m4v" -> raw
        "m3u8" -> raw.takeIf { host == "play-edge.itunes.apple.com" }
        else -> null
    }
}

// The three catalog overrides are served through the same HTTPS endpoint as the site.
internal fun sourceTeaser(title: Title): String? {
    val slot = when {
        title.id == "movie:1318864" -> 0
        title.id == "movie:1760638" -> 1
        title.type == 0 && title.name.replace(Regex("[آ-ی‌ ]|\\b(?:19|20)\\d{2}\\b"), "")
            .equals("SelfCustody", true) -> 2
        else -> return null
    }
    return "${siteOrigins.first()}/api/teaser?id=$slot"
}

internal fun previewSources(url: String): List<Source> {
    val teaser = siteOrigins.firstOrNull { url.startsWith("$it/api/teaser?") }
        ?: return listOf(Source(url, "تیزر"))
    return siteOrigins.map { Source(it + url.removePrefix(teaser), "تیزر") }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal fun playPreview(context: Context, name: String, url: String) {
    val episode = Episode("تیزر", previewSources(url))
    context.startActivity(VideoPlayerActivity.intent(context, name, episode, 0).putExtra("trailer", true))
}

internal fun formatSize(bytes: Long): String {
    val locale = Locale("fa", "IR")
    return if (bytes >= 1_000_000_000L) String.format(locale, "%.2f گیگابایت", bytes / 1e9)
        else String.format(locale, "%.1f مگابایت", bytes / 1e6)
}

internal fun responseSize(status: Int, type: String?, length: String?, range: String?): Long? {
    val mime = type.orEmpty().substringBefore(';').lowercase()
    if (!mime.startsWith("video/") && mime !in setOf("application/octet-stream",
            "application/x-matroska", "application/mp4", "application/force-download")) return null
    return when (status) {
        200 -> length?.toLongOrNull()
        206 -> range?.substringAfterLast('/')?.toLongOrNull()
        else -> null
    }?.takeIf { it > 0 }
}

internal sealed interface SizeResult {
    data class Known(val bytes: Long) : SizeResult
    data object Unknown : SizeResult
    data object ServerUnavailable : SizeResult
}

internal class TitleMedia(private val api: CatalogApi) {
    private val client = OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS).build()
    private val requests = Semaphore(4)
    private val sizes = mutableMapOf<String, Long>()
    private val gson = Gson()

    suspend fun preview(id: String): String? = api.request {
        this.preview(id).use { body ->
            val src = requireNotNull(JsonParser.parseString(body.string()).asJsonObject["src"])
            previewUrl(src.takeIf { it.isJsonPrimitive }?.asString)
        }
    }

    suspend fun bytes(title: Title, source: Source): Long? =
        (size(title, source) as? SizeResult.Known)?.bytes

    // Only send catalog URLs and their original row to the site's size endpoint.
    suspend fun size(title: Title, source: Source): SizeResult = requests.withPermit {
        val url = source.url
        if (source.isStream || !source.playable) return@withPermit SizeResult.Unknown
        synchronized(sizes) { sizes[url] }?.let { return@withPermit SizeResult.Known(it) }
        val payload = gson.toJson(mapOf("url" to url, "shard" to title.shard, "index" to title.index))
        var serverFailed = false
        val remote = try {
            val request = payload.toByteArray().toRequestBody("application/json".toMediaType())
            api.request(timeoutMs = 8_000) {
                size(request).use { body ->
                    requireNotNull(JsonParser.parseString(body.string()).asJsonObject["bytes"])
                        .takeIf { it.isJsonPrimitive }?.asLong?.takeIf { it > 0 }
                }
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            serverFailed = true
            null
        }
        val bytes = remote ?: withContext(Dispatchers.IO) {
            runCatching {
                client.newCall(Request.Builder().url(url).head().build()).execute().use {
                    responseSize(it.code, it.header("Content-Type"), it.header("Content-Length"), it.header("Content-Range"))
                }
            }.getOrNull()
        }
        if (bytes != null) {
            synchronized(sizes) {
                if (sizes.size >= 1500) sizes.remove(sizes.keys.first())
                sizes[url] = bytes
            }
            SizeResult.Known(bytes)
        } else if (serverFailed) SizeResult.ServerUnavailable else SizeResult.Unknown
    }
}

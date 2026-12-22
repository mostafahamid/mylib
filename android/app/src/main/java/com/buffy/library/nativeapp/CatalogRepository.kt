package com.buffy.library.nativeapp

import com.google.gson.JsonParser
import com.google.gson.Strictness
import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.ResponseBody
import retrofit2.Retrofit
import retrofit2.http.GET
import retrofit2.http.Query
import retrofit2.http.POST
import retrofit2.http.Body
import okhttp3.RequestBody
import retrofit2.http.Streaming
import retrofit2.http.Path

interface CatalogApi {
    @Streaming
    @GET("data-index.js")
    suspend fun index(): ResponseBody

    @Streaming
    @GET("shards-{number}.js")
    suspend fun shard(@Path("number") number: Int): ResponseBody

    @Streaming
    @GET("announcement.json")
    suspend fun announcement(): ResponseBody

    @GET("api/preview")
    suspend fun preview(@Query("id") id: String): ResponseBody

    @POST("api/size")
    suspend fun size(@Body request: RequestBody): ResponseBody

    companion object {
        fun create(baseUrl: String = "https://mylib-site.pages.dev/"): CatalogApi =
            Retrofit.Builder()
                .baseUrl(baseUrl)
                .client(OkHttpClient.Builder().callTimeout(25, TimeUnit.SECONDS).build())
                .build()
                .create(CatalogApi::class.java)
    }
}

data class Title(
    val index: Int,
    val shard: Int,
    val name: String,
    val year: Int,
    val posterUrl: String?,
    val rating: Double,
    val series: Boolean,
    val categories: Long,
    val type: Int,
    val flags: Int,
    val countries: String,
    val id: String,
    val updated: Long,
    val episodes: Int,
) {
    val libraryKey: String get() = "$series/$year/$name"
    val kind get() = listOf("فیلم", "سریال", "انیمه", "انیمیشن", "کالکشن", "سایر").getOrElse(type) { "سایر" }
    val quality get() = when {
        flags and 1 != 0 -> "4K"
        flags and 2 != 0 -> "1080p"
        flags and 4 != 0 -> "720p"
        flags and 8 != 0 -> "480p"
        else -> ""
    }
    val searchKey = normalize("$name $year")
    fun matches(bit: Int) = bit < 0 || (categories and (1L shl bit)) != 0L
}

data class Feature(
    val title: Title, val displayName: String, val backdrop: String?,
    val original: String = "", val story: String = "", val preview: String? = null,
)

data class Catalog(
    val movies: List<Title>,
    val series: List<Title>,
    val extras: List<Title>,
    val genres: Map<Int, String>,
    val featured: List<Feature>,
    val release: Pair<String, String>? = null,
    val clips: List<Feature> = emptyList(),
) {
    val all = (movies + series + extras).sortedBy { it.index }
    val anime = extras.filter { it.type == 2 || it.type == 3 }
    fun related(title: Title) = all.asSequence().filter {
        it != title && it.type == title.type && (it.categories and title.categories and 0x7ffffffL) != 0L
    }.sortedByDescending {
        java.lang.Long.bitCount(it.categories and title.categories and 0x7ffffffL) * 10 + it.rating
    }.take(12).toList()

    fun genresFor(title: Title) = genres.filterKeys { it in 0..26 && title.matches(it) }.values
}

internal fun imageUrl(path: String, width: Int = 342) = when {
    path.startsWith("https://") -> path
    path.startsWith("/") -> "https://image.tmdb.org/t/p/w$width$path"
    else -> null
}

class CatalogRepository(
    private val api: CatalogApi,
    private val asset: (String) -> InputStream,
) {
    suspend fun bundled(): Catalog = withContext(Dispatchers.IO) {
        asset("data-index.js").bufferedReader().use { parseIndex(it.readText()) }
    }

    suspend fun details(title: Title, bundled: Boolean): Details = withContext(Dispatchers.IO) {
        // Never mix indexes and shard offsets from different sources.
        val script = if (bundled) {
            asset("shards-${title.shard}.js").bufferedReader().use { it.readText() }
        } else {
            api.shard(title.shard).use { it.readScript() }
        }
        parseDetails(script, title)
    }

    private fun ResponseBody.readScript(): String {
        require(!source().request(12L * 1024 * 1024 + 1))
        return string()
    }

    suspend fun refresh(): Catalog = withContext(Dispatchers.IO) {
        api.index().use { body ->
            // Cap the decoded body even for chunked or compressed responses.
            parseIndex(body.readScript())
        }
    }
}

// build_site.js writes one JSON assignment per line. Never execute remote JavaScript.
internal fun parseIndex(script: String): Catalog {
    val prefix = "window.LIB_INDEX="
    val line = script.lineSequence().first { it.startsWith(prefix) }
    val json = line.removePrefix(prefix).trimEnd().removeSuffix(";")
    val movies = mutableListOf<Title>()
    val series = mutableListOf<Title>()
    val extras = mutableListOf<Title>()
    JsonReader(json.reader()).use { rows ->
        rows.strictness = Strictness.STRICT
        rows.beginArray()
        var index = -1
        while (rows.hasNext()) {
            index++
            rows.beginArray()
            val name = rows.nextString()
            val year = rows.nextInt()
            val type = rows.nextInt()
            rows.skipValue() // reserved source mask
            val flags = rows.nextInt()
            val links = rows.nextInt()
            val shard = rows.nextInt()
            val poster = rows.nextString()
            val rating = rows.nextDouble()
            val genres = if (rows.hasNext()) rows.nextLong() else 0L
            val special = if (rows.hasNext()) rows.nextLong() else 0L
            val countries = if (rows.hasNext()) rows.nextString() else ""
            val id = if (rows.hasNext()) rows.nextString() else ""
            val updated = if (rows.hasNext()) rows.nextLong() else 0L
            val episodes = if (rows.hasNext()) rows.nextInt() else 0
            while (rows.hasNext()) rows.skipValue()
            rows.endArray()

            // Match the movie and series rails in site/app.js.
            if (links <= 0 || name.isBlank()) continue
            val section = when (type) {
                0 -> movies
                1 -> series
                else -> extras
            }
            section.add(Title(index, shard, name, year, imageUrl(poster), rating,
                type == 1, genres or (special shl 27), type, flags, countries, id, updated, episodes))
        }
        rows.endArray()
        require(rows.peek() == JsonToken.END_DOCUMENT)
    }
    require(movies.isNotEmpty() && series.isNotEmpty())
    fun assignment(key: String) = script.lineSequence()
        .firstOrNull { it.startsWith("window.$key=") }
        ?.substringAfter('=')?.trimEnd()?.removeSuffix(";")?.let { JsonParser.parseString(it) }

    val categories = assignment("LIB_META")?.asJsonObject?.getAsJsonArray("categories")
        ?.associate { it.asJsonObject.run { get("bit").asInt to get("label").asString } }.orEmpty()
    fun features(key: String) = assignment(key)?.asJsonArray?.mapNotNull { item ->
        val data = item.asJsonObject
        val id = data["i"].asInt
        fun lookup(list: List<Title>) = list.getOrNull(list.binarySearchBy(id) { it.index })
        val title = lookup(movies) ?: lookup(series) ?: lookup(extras) ?: return@mapNotNull null
        Feature(title, data["fa"]?.asString.orEmpty().ifBlank { title.name },
            imageUrl(data["b"]?.asString.orEmpty(), 780),
            data["en"]?.asString.orEmpty(), data["ov"]?.asString.orEmpty(),
            previewUrl(data["preview"]?.asString))
    }.orEmpty()
    val release = assignment("LIB_META")?.asJsonObject?.get("release")?.takeIf { it.isJsonObject }
        ?.asJsonObject?.let {
            val url = it["url"]?.asString.orEmpty()
            val name = it["version"]?.asString.orEmpty()
            if (url.startsWith("https://") && name.isNotBlank()) name to url else null
        }
    // Retain original indices for the detail shards even when the rows arrive out of order.
    return Catalog(movies.sortedByDescending { it.updated }, series.sortedByDescending { it.updated },
        extras.sortedByDescending { it.updated }, categories, features("LIB_FEATURED"), release,
        features("LIB_CLIPS").filter { it.preview != null })
}

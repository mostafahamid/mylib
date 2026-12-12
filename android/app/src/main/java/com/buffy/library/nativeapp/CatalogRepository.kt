package com.buffy.library.nativeapp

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
import retrofit2.http.Streaming
import retrofit2.http.Path

interface CatalogApi {
    @Streaming
    @GET("data-index.js")
    suspend fun index(): ResponseBody

    @Streaming
    @GET("shards-{number}.js")
    suspend fun shard(@Path("number") number: Int): ResponseBody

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
)

data class Catalog(val movies: List<Title>, val series: List<Title>)

class CatalogRepository(
    private val api: CatalogApi,
    private val asset: (String) -> InputStream,
) {
    suspend fun bundled(): Catalog = withContext(Dispatchers.IO) {
        asset("data-index.js").bufferedReader().use { parseIndex(it.readText()) }
    }

    suspend fun episodes(title: Title, bundled: Boolean): List<Episode> = withContext(Dispatchers.IO) {
        // Never mix indexes and shard offsets from different sources.
        val script = if (bundled) {
            asset("shards-${title.shard}.js").bufferedReader().use { it.readText() }
        } else {
            api.shard(title.shard).use { it.readScript() }
        }
        parseEpisodes(script, title)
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
            rows.skipValue() // quality flags
            val links = rows.nextInt()
            val shard = rows.nextInt()
            val poster = rows.nextString()
            val rating = rows.nextDouble()
            while (rows.hasNext()) rows.skipValue()
            rows.endArray()

            // Match the movie and series rails in site/app.js.
            if (links <= 0 || name.isBlank()) continue
            val section = when (type) {
                0 -> movies
                1 -> series
                else -> continue
            }
            val url = when {
                poster.startsWith("https://") -> poster
                poster.startsWith("/") -> "https://image.tmdb.org/t/p/w342$poster"
                else -> null
            }
            section.add(Title(index, shard, name, year, url, rating))
        }
        rows.endArray()
        require(rows.peek() == JsonToken.END_DOCUMENT)
    }
    require(movies.isNotEmpty() && series.isNotEmpty())
    return Catalog(movies, series)
}

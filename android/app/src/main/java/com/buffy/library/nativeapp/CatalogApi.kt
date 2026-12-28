package com.buffy.library.nativeapp

import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.HttpException
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query
import retrofit2.http.Streaming

internal val siteOrigins = listOf(
    "https://app.khouzkhabar.cv",
    "https://backup.khouzkhabar.cv",
    "https://mylib-site.pages.dev",
)

internal interface CatalogEndpoint {
    @Streaming
    @GET("data-index.js")
    suspend fun index(): ResponseBody

    @Streaming
    @GET("shards-{number}.js")
    suspend fun shard(@Path("number") number: Int): ResponseBody

    @GET("announcement.json")
    suspend fun announcement(): ResponseBody

    @GET("api/preview")
    suspend fun preview(@Query("id") id: String): ResponseBody

    // This POST only looks up metadata; replaying it on another origin is safe.
    @POST("api/size")
    suspend fun size(@Body request: RequestBody): ResponseBody
}

class CatalogApi private constructor(private val endpoints: List<CatalogEndpoint>) {
    companion object {
        private val client = OkHttpClient.Builder()
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .callTimeout(90, TimeUnit.SECONDS)
            .followRedirects(false)
            .build()

        fun create(vararg baseUrls: String): CatalogApi {
            val origins = if (baseUrls.isEmpty()) siteOrigins else baseUrls.toList()
            return CatalogApi(origins.map { origin ->
                Retrofit.Builder()
                    .baseUrl(origin)
                    .client(client)
                    .build()
                    .create(CatalogEndpoint::class.java)
            })
        }
    }

    // Include reading and parsing in each attempt: a block page can also be HTTP 200.
    internal suspend fun <T> request(
        timeoutMs: Long = 10_000,
        read: suspend CatalogEndpoint.() -> T,
    ): T = withContext(Dispatchers.IO) {
        for ((i, endpoint) in endpoints.withIndex()) {
            currentCoroutineContext().ensureActive()
            try {
                // A valid JSON response may represent an absent preview or unknown size.
                val result = withTimeoutOrNull(timeoutMs) { Result.success(endpoint.read()) }
                    ?: throw SocketTimeoutException("MyLip endpoint timed out")
                return@withContext result.getOrThrow()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (failure: Exception) {
                currentCoroutineContext().ensureActive()
                if (i == endpoints.lastIndex) throw failure
                if (failure is HttpException && failure.code() in listOf(400, 401, 415, 422, 429)) throw failure
            }
        }
        error("No MyLip endpoint configured")
    }
}

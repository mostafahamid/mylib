package com.buffy.library.nativeapp

import com.google.gson.JsonParser
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class CatalogTest {
    private val index = File("../../site/data-index.js")

    @Test
    fun bundledAndHttpCatalogMatchWebsite() = runBlocking {
        MockWebServer().use { server ->
            val script = index.readText()
            server.enqueue(MockResponse().setBody(script))
            val repo = CatalogRepository(CatalogApi.create(server.url("/").toString()), { index.inputStream() })
            val actual = repo.refresh()
            assertEquals("/data-index.js", server.takeRequest().path)
            assertEquals(repo.bundled(), actual)

            val rows = JsonParser.parseString(
                script.substringAfter("window.LIB_INDEX=").substringBefore(";\nwindow.LIB_FEATURED=")
            ).asJsonArray.map { it.asJsonArray }
            listOf(actual.movies, actual.series).forEachIndexed { type, section ->
                val expected = rows.filter { it[2].asInt == type && it[5].asInt > 0 }
                assertEquals(expected.map { it[0].asString }, section.map { it.name })
                assertEquals(expected.map { it[1].asInt }, section.map { it.year })
                assertEquals(expected.map { it[8].asDouble }, section.map { it.rating })
                assertTrue(section.any { it.posterUrl?.startsWith("https://") == true })
            }
        }
    }

    @Test
    fun invalidResponsesCannotReplaceCatalog() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503))
            server.enqueue(MockResponse().setBody(index.readText().take(10000)))
            val repo = CatalogRepository(CatalogApi.create(server.url("/").toString()), { index.inputStream() })
            repeat(2) { assertTrue(runCatching { repo.refresh() }.isFailure) }
            assertTrue(repo.bundled().movies.isNotEmpty())
        }
    }

    @Test
    fun detailRequestsUseOriginalIndexAfterFiltering() = runBlocking {
        MockWebServer().use { server ->
            val api = CatalogApi.create(server.url("/").toString())
            val repo = CatalogRepository(api) { index.parentFile.resolve(it).inputStream() }
            val catalog = repo.bundled()
            for (title in listOf(catalog.movies.first(), catalog.series.first(), catalog.movies.last())) {
                val file = "shards-${title.shard}.js"
                server.enqueue(MockResponse().setBody(index.parentFile.resolve(file).readText()))
                val episodes = repo.episodes(title, bundled = false)
                assertEquals("/$file", server.takeRequest().path)
                assertEquals(repo.episodes(title, bundled = true), episodes)
                assertTrue(episodes.isNotEmpty())
                assertTrue(episodes.all { ep -> ep.sources.all { it.url.startsWith("https://") } })
            }
        }
    }

    @Test
    fun liveCatalog() = runBlocking {
        assumeTrue(System.getenv("MYLIB_TEST_LIVE") == "true")
        val live = CatalogRepository(CatalogApi.create(), { index.inputStream() }).refresh()
        assertTrue(live.movies.isNotEmpty() && live.series.isNotEmpty())
        println("MyLib live movies=${live.movies.size} series=${live.series.size}")
    }
}

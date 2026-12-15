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
    private val site = File("../../site")
    private val index = site.resolve("data-index.js")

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
            val animation = rows.filter { it[2].asInt in 2..3 && it[5].asInt > 0 }
            assertEquals(animation.map { it[0].asString }, actual.anime.map { it.name })
            assertTrue(findTitles(actual.anime, "Toy Story ۲۰۱۰", "").isNotEmpty())
            assertTrue(findTitles(actual.anime, "Storry", "").any { it.name.contains("Story") })
            val correction = findTitles(actual.anime, "Toy Storry ۲۰۱۰", "")
            assertTrue(correction.isNotEmpty() && correction.all { it.year == 2010 })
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
            val repo = CatalogRepository(api) { site.resolve(it).inputStream() }
            val catalog = repo.bundled()
            for (title in listOf(catalog.movies.first(), catalog.series.first(), catalog.movies.last())) {
                val file = "shards-${title.shard}.js"
                server.enqueue(MockResponse().setBody(site.resolve(file).readText()))
                val episodes = repo.details(title, bundled = false).episodes
                assertEquals("/$file", server.takeRequest().path)
                assertEquals(repo.details(title, bundled = true).episodes, episodes)
                assertTrue(episodes.isNotEmpty())
                assertTrue(episodes.all { ep -> ep.sources.all { it.url.startsWith("https://") } })
            }
        }
    }

    @Test
    fun featuredAndSeasonsUseTheOriginalWebsiteRows() {
        val catalog = parseIndex(index.readText())
        assertTrue(catalog.featured.isNotEmpty())
        assertTrue(catalog.featured.all { it.title in catalog.movies && "همه" !in catalog.genresFor(it.title) })
        val series = catalog.series.first { it.name.contains("A.B.I.") }
        val script = site.resolve("shards-${series.shard}.js").readText()
        val details = parseDetails(script, series)
        val seasons = details.episodes.groupBy { it.season }
        assertTrue(details.synopsis.isNotBlank())
        assertTrue(seasons.keys.containsAll(listOf(0, 1, 2)))
        assertEquals(1, seasons.getValue(1).first().number)
        val episode = seasons.getValue(2).first()
        assertEquals(19, episode.number)
        val shard = JsonParser.parseString(script.substringAfter(',').substringBeforeLast(");")).asJsonObject
        val row = shard["recs"].asJsonArray[series.index - shard["start"].asInt].asJsonObject
        val rawSeason = row["s"].asJsonArray.first { it.asJsonArray[0].asInt == 2 }.asJsonArray
        val links = rawSeason[1].asJsonArray.first().asJsonArray[1].asJsonArray
        assertEquals(links.map { it.asJsonArray[0].asString }, episode.sources.map { it.url })
        val target = DownloadTarget(series.name, episode, episode.sources.first())
        assertTrue(target.fileName(1).endsWith(".mkv"))
        assertTrue(target.fileName(1).contains("19"))
        assertFalse(target.fileName(1).contains('/'))
    }

    @Test
    fun liveCatalog() = runBlocking {
        assumeTrue(System.getenv("MYLIB_TEST_LIVE") == "true")
        val live = CatalogRepository(CatalogApi.create(), { index.inputStream() }).refresh()
        assertTrue(live.movies.isNotEmpty() && live.series.isNotEmpty())
        println("MyLib live movies=${live.movies.size} series=${live.series.size}")
    }
}

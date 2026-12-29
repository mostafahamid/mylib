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
                script.substringAfter("window.LIB_INDEX=").substringBefore("window.LIB_FEATURED=")
                    .trimEnd().removeSuffix(";")
            ).asJsonArray.map { it.asJsonArray }
            assertEquals(rows.filter { it[5].asInt == 0 }.map { it[12].asString }, actual.archive.map { it.id })
            assertTrue(actual.archive.all { !it.available && it.posterUrl != null })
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
        assertTrue(catalog.featured.all { it.title in catalog.all && "همه" !in catalog.genresFor(it.title) })
        val series = catalog.series.first { it.name.contains("A.B.I.") }
        val script = site.resolve("shards-${series.shard}.js").readText()
        val details = parseDetails(script, series)
        val seasons = details.episodes.groupBy { it.season }
        assertTrue(details.synopsis.isNotBlank())
        assertTrue(seasons.keys.containsAll(listOf(1, 2)))
        assertEquals(1, seasons.getValue(1).first().number)
        val episode = seasons.getValue(2).first()
        val shard = JsonParser.parseString(script.substringAfter(',').substringBeforeLast(");")).asJsonObject
        val row = shard["recs"].asJsonArray[series.index - shard["start"].asInt].asJsonObject
        val rawSeason = row["s"].asJsonArray.first { it.asJsonArray[0].asInt == 2 }.asJsonArray
        val rawEpisode = rawSeason[1].asJsonArray.first().asJsonArray
        assertEquals(rawEpisode[0].asInt, episode.number)
        val links = rawEpisode[1].asJsonArray
        assertEquals(links.map { it.asJsonArray[0].asString }, episode.sources.map { it.url })
        val target = DownloadTarget(series.name, episode, episode.sources.first())
        assertTrue(target.fileName(1).endsWith("." + episode.sources.first().extension))
        assertTrue(target.fileName(1).contains(episode.number.toString()))
        assertFalse(target.fileName(1).contains('/'))
    }

    @Test
    fun cinematicCatalogMatchesDetailTrailers() {
        val catalog = parseIndex(index.readText())
        if (index.readText().contains("window.LIB_CLIPS=")) {
            assertTrue(catalog.clips.isNotEmpty())
            assertTrue(catalog.featured.any { it.preview != null && it.story.isNotBlank() })
            for (item in catalog.clips + catalog.featured.filter { it.preview != null }) {
                val script = site.resolve("shards-${item.title.shard}.js").readText()
                val info = parseDetails(script, item.title)
                assertEquals(item.preview, info.trailer)
                assertTrue(info.episodes.none { ep -> ep.sources.any { it.url == item.preview } })
            }
        }
        for (group in listOf(catalog.movies, catalog.series, catalog.anime)) {
            assertTrue(group.zipWithNext().all { (a,b) -> a.updated >= b.updated })
        }
    }

    @Test
    fun labelsAndSizesUseTheExactVersion() {
        val series = parseIndex(index.readText()).series.first()
        val script = """window.LIB_SHARD(${series.shard},{"start":${series.index},"recs":[{"s":[[1,[[1,[
            ["https://example.org/ep.mkv","720p","hard",0],
            ["https://example.org/download/1?format=mp4","720p","",1],
            ["https://example.org/other.mkv","480p","nosub",0],
            ["https://example.org/raw.mkv","1080p","",0]
        ]]]]]}]});"""
        val ep = parseDetails(script, series).episodes.single()
        assertEquals("720p · زیرنویس چسبیده", ep.sources[0].label)
        assertEquals("mp4", versionFor(ep, "720p · دوبله")?.extension)
        assertEquals("480p · بدون زیرنویس", ep.sources[2].label)
        assertTrue(ep.sources[3].label.contains("نامشخص"))
        assertNull(versionFor(ep, "480p · دوبله"))
        assertEquals(9999L, responseSize(206,"video/mp4","1","bytes 0-0/9999"))
        assertNull(responseSize(206,"video/mp4","1",null))
        assertNull(responseSize(200,"text/html","512",null))
        assertNull(previewUrl("https://www.youtube.com/watch?v=1"))
    }

    @Test
    fun previewLookupAndSizeRequestsUsePublishedIdentifiers() = runBlocking {
        MockWebServer().use { server ->
            val api = CatalogApi.create(server.url("/").toString())
            val media = TitleMedia(api)
            val title = parseIndex(index.readText()).movies.first()
            val src = "https://play-edge.itunes.apple.com/WebObjects/MZPlayLocal.woa/hls/playlist.m3u8?id=2"
            server.enqueue(MockResponse().setBody("""{"src":"$src"}"""))
            assertEquals(src, media.preview("movie:42"))
            assertEquals("movie:42", server.takeRequest().requestUrl?.queryParameter("id"))
            val source = Source("https://example.org/video.mp4", "720p")
            server.enqueue(MockResponse().setBody("""{"bytes":700000000}"""))
            assertEquals(700000000L, media.bytes(title, source))
            val request = server.takeRequest()
            assertEquals("application/json", request.getHeader("Content-Type"))
            val data = JsonParser.parseString(request.body.readUtf8()).asJsonObject
            assertEquals(title.shard, data["shard"].asInt)
            assertEquals(title.index, data["index"].asInt)
            assertEquals(source.url, data["url"].asString)
            assertEquals(700000000L, media.bytes(title, source))
            assertEquals(2, server.requestCount)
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

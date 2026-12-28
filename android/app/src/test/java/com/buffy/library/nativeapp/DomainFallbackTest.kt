package com.buffy.library.nativeapp

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Test

class DomainFallbackTest {
    private val catalog = """window.LIB_INDEX=[["Film",2025,0,0,0,1,7,"",8],["Series",2024,1,0,0,1,7,"",7]];"""
    private val shard = """window.LIB_SHARD(7,{"start":0,"recs":[{"d":[["https://example.org/a.mp4","720p",""]]}]});"""

    private fun exercise(test: suspend (MockWebServer, CatalogApi) -> Unit) = runBlocking {
        MockWebServer().use { server ->
            val urls = listOf("primary", "backup", "pages").map { server.url("/$it/").toString() }
            test(server, CatalogApi.create(*urls.toTypedArray()))
        }
    }

    @Test
    fun catalogUsesThirdSiteAfterHttpErrorAndBlockPageThenRetriesPrimary() = exercise { server, api ->
        val repo = CatalogRepository(api) { error("Expected live data") }
        server.enqueue(MockResponse().setResponseCode(522))
        server.enqueue(MockResponse().setBody("<html>Blocked</html>"))
        server.enqueue(MockResponse().setBody(catalog))
        assertEquals("Film", repo.refresh().movies.single().name)
        server.enqueue(MockResponse().setBody(catalog))
        assertEquals("Series", repo.refresh().series.single().name)
        assertEquals(listOf("/primary/data-index.js", "/backup/data-index.js", "/pages/data-index.js",
            "/primary/data-index.js"), List(server.requestCount) { server.takeRequest().path })
    }

    @Test
    fun interruptedShardUsesNextSiteAndStops() = exercise { server, api ->
        server.enqueue(MockResponse().setBody(shard).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
        server.enqueue(MockResponse().setBody(shard))
        val title = parseIndex(catalog).movies.single()
        val details = CatalogRepository(api) { error("Unexpected asset") }.details(title, false)
        assertEquals("https://example.org/a.mp4", details.episodes.single().sources.single().url)
        assertEquals(2, server.requestCount)
        assertEquals("/primary/shards-7.js", server.takeRequest().path)
        assertEquals("/backup/shards-7.js", server.takeRequest().path)
    }

    @Test
    fun allSitesFailWithoutLosingBundledCatalog() = exercise { server, api ->
        repeat(3) { server.enqueue(MockResponse().setResponseCode(503)) }
        val repo = CatalogRepository(api) { catalog.byteInputStream() }
        assertTrue(runCatching { repo.refresh() }.isFailure)
        assertEquals(3, server.requestCount)
        assertEquals("Film", repo.bundled().movies.single().name)
    }

    @Test
    fun lookupPreservesQueryAndReplaysReadOnlyPost() = exercise { server, api ->
        val media = TitleMedia(api)
        server.enqueue(MockResponse().setResponseCode(403))
        server.enqueue(MockResponse().setBody("""{"src":null}"""))
        assertNull(media.preview("movie:42"))
        assertEquals(2, server.requestCount)
        for (site in listOf("primary", "backup")) {
            val url = server.takeRequest().requestUrl!!
            assertEquals("/$site/api/preview", url.encodedPath)
            assertEquals("movie:42", url.queryParameter("id"))
        }
        server.enqueue(MockResponse().setResponseCode(502))
        server.enqueue(MockResponse().setBody("""{"bytes":123456}"""))
        val title = parseIndex(catalog).movies.single()
        assertEquals(123456L, media.bytes(title, Source("https://example.org/a.mp4", "720p")))
        val first = server.takeRequest()
        val second = server.takeRequest()
        assertEquals("POST", second.method)
        assertEquals("/backup/api/size", second.path)
        assertEquals(first.body.readUtf8(), second.body.readUtf8())
    }

    @Test
    fun announcementFallsBackOnBadJson() = exercise { server, api ->
        server.enqueue(MockResponse().setBody("bad response"))
        server.enqueue(MockResponse().setBody("""{"popup":{"id":"ok","body":"message"}}"""))
        assertEquals("ok", fetchAnnouncement(api)?.popup?.id)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun timeoutAdvancesButCancellationStops() = exercise { server, api ->
        server.enqueue(MockResponse().setHeadersDelay(2, TimeUnit.SECONDS).setBody("slow"))
        server.enqueue(MockResponse().setBody("ok"))
        assertEquals("ok", api.request(timeoutMs = 600) { announcement().use { it.string() } })
        assertEquals(2, server.requestCount)
        var calls = 0
        val cancelled = runCatching { api.request<Unit> { calls++; throw CancellationException() } }
        assertTrue(cancelled.exceptionOrNull() is CancellationException)
        assertEquals(1, calls)
    }

    @Test
    fun localTeasersFollowSiteOrderWithoutRewritingExternalVideos() {
        val title = parseIndex(catalog).movies.single().copy(id = "movie:1318864")
        val sources = previewSources(requireNotNull(sourceTeaser(title)))
        assertEquals(listOf("https://app.khouzkhabar.cv/api/teaser?id=0",
            "https://backup.khouzkhabar.cv/api/teaser?id=0",
            "https://mylib-site.pages.dev/api/teaser?id=0"), sources.map { it.url })
        val other = "https://example.org/api/teaser?id=0"
        assertEquals(other, previewSources(other).single().url)
    }
}

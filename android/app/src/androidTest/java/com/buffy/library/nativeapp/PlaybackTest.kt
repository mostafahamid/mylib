package com.buffy.library.nativeapp

import android.content.Context
import android.net.Uri
import android.content.res.Configuration
import android.os.SystemClock
import android.util.Log
import androidx.lifecycle.ViewModelProvider
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

@UnstableApi
class PlaybackTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun rendersNetworkVideoAndAudio() {
        var loaded: Catalog? = null
        var live = false
        ActivityScenario.launch(MainActivity::class.java).use { home ->
            val timeout = SystemClock.elapsedRealtime() + 40000
            while (loaded == null && SystemClock.elapsedRealtime() < timeout) {
                SystemClock.sleep(300)
                home.onActivity {
                    val model = ViewModelProvider(it)[HomeViewModel::class.java]
                    if (!model.loading) {
                        loaded = model.catalog
                        live = !model.bundled
                    }
                }
            }
        }
        val catalog = requireNotNull(loaded) { "Home failed to load the catalog" }
        val candidates = mutableListOf<Pair<String, String>>()
        runBlocking {
            Log.i("MyLibProof", "catalog live=$live movies=${catalog.movies.size} series=${catalog.series.size}")
            // Exercise a small selection of independent hosts from the first catalog shard.
            val first = catalog.movies.first()
            val script = if (live) {
                CatalogApi.create().shard(first.shard).use { it.string() }
            } else {
                context.assets.open("shards-${first.shard}.js").bufferedReader().use { it.readText() }
            }
            val hosts = mutableSetOf<String>()
            for (movie in catalog.movies.takeWhile { it.shard == first.shard }) {
                val sources = parseDetails(script, movie).episodes.firstOrNull()?.sources ?: continue
                val choice = sources.firstOrNull { it.label.contains("720") } ?: sources.first()
                val host = Uri.parse(choice.url).host ?: continue
                if (hosts.add(host)) candidates.add("MyLib-${hosts.size}" to choice.url)
                if (hosts.size == 5) break
            }
        }
        // Public HLS streams isolate the player from third-party catalog host outages.
        candidates.add("Mux" to "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8")
        candidates.add("Apple" to "https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_16x9/bipbop_16x9_variant.m3u8")
        for ((provider, url) in candidates) {
            val episode = Episode(provider, listOf(Source(url, provider)))
            val intent = VideoPlayerActivity.intent(context, provider, episode, 0)
            ActivityScenario.launch<VideoPlayerActivity>(intent).use { scenario ->
                var rendered = false
                var failed = false
                val end = SystemClock.elapsedRealtime() + 25000
                while (!rendered && !failed && SystemClock.elapsedRealtime() < end) {
                    SystemClock.sleep(500)
                    scenario.onActivity { activity ->
                        val player = requireNotNull(activity.player)
                        val video = player.videoDecoderCounters?.renderedOutputBufferCount ?: 0
                        val audio = player.audioDecoderCounters?.renderedOutputBufferCount ?: 0
                        val position = player.currentPosition
                        failed = player.playerError != null
                        rendered = player.isPlaying && position >= 4000 && video >= 20 && audio >= 20 &&
                            player.videoSize.width > 0 && player.volume > 0f
                        if (rendered || failed) {
                            val http = (player.playerError?.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode
                            Log.i("MyLibProof", "$provider http=$http playing=$rendered video=$video audio=$audio ms=$position error=${player.playerError?.errorCodeName}")
                        }
                    }
                }
                if (!failed && !rendered) Log.i("MyLibProof", "$provider timeout")
                if (rendered) {
                    scenario.onActivity {
                        assertEquals(Configuration.ORIENTATION_LANDSCAPE, it.resources.configuration.orientation)
                        val player = requireNotNull(it.player)
                        player.pause()
                        assertFalse(player.playWhenReady)
                        val before = player.currentPosition
                        player.seekForward()
                        assertTrue(player.currentPosition > before)
                        player.seekBack()
                        assertTrue(player.currentPosition <= before + 500)
                        player.play()
                    }
                    scenario.recreate()
                    scenario.onActivity { assertTrue(requireNotNull(it.player).currentPosition >= 3000) }
                    return
                }
            }
        }
        fail("No network source rendered both audio and video")
    }
}

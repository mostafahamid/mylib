package com.buffy.library.nativeapp

import android.content.Context
import android.content.res.Configuration
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.util.UnstableApi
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
        val repository = CatalogRepository(CatalogApi.create()) { context.assets.open(it) }
        val candidates = mutableListOf<Pair<String, String>>()
        runBlocking {
            val remote = runCatching { repository.refresh() }.getOrNull()
            val catalog = remote ?: repository.bundled()
            Log.i("MyLibProof", "catalog live=${remote != null} movies=${catalog.movies.size} series=${catalog.series.size}")
            val title = catalog.movies.first()
            val options = runCatching { repository.episodes(title, remote == null) }.getOrNull()
            options?.firstOrNull()?.sources?.lastOrNull { it.label.contains("720") }?.let {
                candidates.add("MyLib" to it.url)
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
                val end = SystemClock.elapsedRealtime() + 45000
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
                            Log.i("MyLibProof", "$provider playing=$rendered video=$video audio=$audio ms=$position error=${player.playerError?.errorCodeName}")
                        }
                    }
                }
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

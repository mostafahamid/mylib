package com.buffy.library.nativeapp

import androidx.media3.common.PlaybackException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackSupportTest {
    @Test
    fun networkCausesAreIdentified() {
        listOf(
            UnknownHostException("offline"),
            ConnectException("connection refused"),
            SocketTimeoutException("timed out"),
        ).forEach { cause ->
            assertEquals(cause.toString(), PlaybackFailureKind.NETWORK,
                playbackFailureKind(PlaybackException.ERROR_CODE_IO_UNSPECIFIED, cause))
        }
        val wrapped = IOException("wrapper", ConnectException("refused"))
        assertEquals(PlaybackFailureKind.NETWORK,
            playbackFailureKind(PlaybackException.ERROR_CODE_IO_UNSPECIFIED, wrapped))
        assertEquals(PlaybackFailureKind.NETWORK,
            playbackFailureKind(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT, null))
        assertEquals(PlaybackFailureKind.NETWORK,
            playbackFailureKind(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, null))
    }

    @Test
    fun serverAndFormatErrorsAreNotNetworkErrors() {
        assertEquals(PlaybackFailureKind.OTHER,
            playbackFailureKind(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, null))
        assertEquals(PlaybackFailureKind.OTHER,
            playbackFailureKind(PlaybackException.ERROR_CODE_DECODING_FAILED, IllegalStateException("unsupported")))
    }

    @Test
    fun progressIsSavedOnlyInTheUsefulPartOfTheVideo() {
        assertFalse(ResumePolicy.shouldSave(0, 0)) // still loading / not started
        assertFalse(ResumePolicy.shouldSave(999, 600_000))
        assertTrue(ResumePolicy.shouldSave(1_000, 600_000))
        assertTrue(ResumePolicy.shouldSave(120_000, 600_000))
        assertTrue(ResumePolicy.shouldSave(120_000, 0)) // live or unknown duration
        // Near the credits: finish the episode instead of offering to resume the credits.
        assertFalse(ResumePolicy.shouldSave(585_000, 600_000))
        assertTrue(ResumePolicy.isFinished(585_000, 600_000))
        assertTrue(ResumePolicy.isFinished(600_000, 600_000))
        assertFalse(ResumePolicy.isFinished(584_999, 600_000))
        assertFalse(ResumePolicy.isFinished(585_000, 0))
    }

    @Test
    fun resumeTimeIsFormattedForTheContinueButton() {
        assertEquals("0:00", formatPlaybackTime(0))
        assertEquals("0:59", formatPlaybackTime(59_999))
        assertEquals("1:00", formatPlaybackTime(60_000))
        assertEquals("12:34", formatPlaybackTime(754_000))
        assertEquals("1:02:03", formatPlaybackTime(3_723_000))
        assertEquals("0:00", formatPlaybackTime(-5))
    }
}

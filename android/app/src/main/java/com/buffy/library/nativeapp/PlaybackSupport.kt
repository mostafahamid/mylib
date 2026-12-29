package com.buffy.library.nativeapp

import androidx.media3.common.PlaybackException
import java.io.InterruptedIOException
import java.net.SocketException
import java.net.UnknownHostException

internal enum class PlaybackFailureKind { NETWORK, OTHER }

/** Distinguishes connectivity failures from server/format failures so the player can give useful advice. */
internal fun playbackFailureKind(errorCode: Int, cause: Throwable?): PlaybackFailureKind {
    if (errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
        errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
    ) return PlaybackFailureKind.NETWORK
    var cause: Throwable? = cause
    while (cause != null) {
        if (cause is SocketException || cause is UnknownHostException || cause is InterruptedIOException) {
            return PlaybackFailureKind.NETWORK
        }
        cause = cause.cause
    }
    return PlaybackFailureKind.OTHER
}

/** Rules for keeping watch progress useful for "continue watching". */
internal object ResumePolicy {
    const val MIN_SAVE_MS = 1_000L
    const val NEAR_END_MS = 15_000L

    /** Within the final seconds a title counts as watched instead of offering to resume the credits. */
    fun isFinished(positionMs: Long, durationMs: Long): Boolean =
        durationMs > 0 && positionMs > 0 && positionMs >= durationMs - NEAR_END_MS

    fun shouldSave(positionMs: Long, durationMs: Long): Boolean =
        positionMs >= MIN_SAVE_MS && !isFinished(positionMs, durationMs)
}

internal fun formatPlaybackTime(ms: Long): String {
    val total = (ms.coerceAtLeast(0L)) / 1000
    val hours = total / 3600
    val minutes = (total % 3600) / 60
    val seconds = total % 60
    return if (hours > 0) "$hours:${minutes.twoDigits()}:${seconds.twoDigits()}"
    else "$minutes:${seconds.twoDigits()}"
}

private fun Long.twoDigits() = toString().padStart(2, '0')

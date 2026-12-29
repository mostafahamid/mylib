package com.buffy.library.nativeapp

import android.app.DownloadManager
import android.content.ClipboardManager
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.filters.SdkSuppress
import java.security.MessageDigest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class DownloadTest {
    @get:Rule val ui = createAndroidComposeRule<ComponentActivity>()

    // Small real MP4 from the AndroidX Media test suite, pinned for byte-for-byte verification.
    @Test
    @SdkSuppress(minSdkVersion = 29)
    fun copyAndDownloadRealFile() {
        val url = "https://raw.githubusercontent.com/androidx/media/8c6678b657ede1e7883fc164ef73ed483c7796c3/" +
            "libraries/test_data/src/test/assets/media/dash/multi-period-with-offset/sample.video.mp4"
        val source = Source(url, "MP4")
        val item = DownloadTarget("AndroidX Media ${SystemClock.elapsedRealtime()}", Episode("پخش", listOf(source)), source)
        val activity = ui.activity
        val manager = activity.getSystemService(DownloadManager::class.java)
        // Use an isolated host so catalog requests cannot outlive this test.
        ui.setContent {
            LibraryTheme {
                var sheet by remember { mutableStateOf(true) }
                if (sheet) DownloadSheet(item) { sheet = false } else DownloadsScreen()
            }
        }
        ui.onNodeWithText("ADM").assertExists()
        ui.onNodeWithText("1DM").assertExists()
        ui.onNodeWithContentDescription("کپی لینک دانلود").assertIsDisplayed().performClick()
        ui.runOnIdle {
            val text = activity.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text
            assertEquals(url, text?.toString())
            assertEquals(url, shareLink(url).getStringExtra(Intent.EXTRA_TEXT))
        }
        ui.onNodeWithTag("native-download").assertIsDisplayed().performClick()
        var transfer: Transfer? = null
        try {
            ui.waitUntil(45000) {
                transfer = manager.transfers().firstOrNull { it.title == item.displayName }
                transfer?.active == false
            }
            val row = requireNotNull(transfer)
            assertTrue("Unexpected download state: ${row.status} / ${row.reason}", row.done)
            val bytes = activity.contentResolver.openInputStream(manager.getUriForDownloadedFile(row.id)!!)!!.use { it.readBytes() }
            val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
            assertEquals("7e3f3c5c412a499cbe8725112de33c17de33198764420aadb21db0e5e3459431", hash)
            // DownloadManager runs in real time, but the screen's 1.5 s refresh
            // delay runs on the Compose test clock. Advance past a refresh after
            // the verified download, even on emulators rendering very slowly.
            ui.waitUntil(15000) {
                ui.mainClock.advanceTimeBy(1600)
                ui.onAllNodesWithText("دریافت شد").fetchSemanticsNodes().isNotEmpty()
            }
            ui.onNodeWithText(item.displayName).assertIsDisplayed()
            Log.i("MyLibProof", "Clipboard matched and Android DownloadManager verified ${bytes.size} bytes by SHA-256")
        } finally {
            transfer?.let { manager.remove(it.id) }
            Log.i("MyLibProof", "Download test cleanup finished")
        }
    }
}

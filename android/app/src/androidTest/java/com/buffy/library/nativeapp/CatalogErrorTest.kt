package com.buffy.library.nativeapp

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class CatalogErrorTest {
    @get:Rule val ui = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun offlineCatalogSuggestsTurningVpnOnAndOffersRetry() {
        val activity = ui.activity
        val message = activity.getString(R.string.catalog_offline)
        var attempts = 0
        ui.setContent { LibraryTheme { CatalogError(message) { attempts++ } } }

        ui.onNodeWithText(message).assertIsDisplayed()
        ui.onNodeWithText("VPN را روشن کنید", substring = true).assertIsDisplayed()
        ui.onNodeWithText(activity.getString(R.string.playback_vpn_hint)).assertDoesNotExist()
        ui.onNodeWithText(activity.getString(R.string.retry)).assertIsDisplayed().performClick()
        ui.runOnIdle { assertEquals(1, attempts) }
    }
}

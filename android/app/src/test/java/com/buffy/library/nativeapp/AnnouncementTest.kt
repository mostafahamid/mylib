package com.buffy.library.nativeapp

import org.junit.Assert.*
import org.junit.Test

class AnnouncementTest {
    @Test
    fun parsesActivePopupAndNotification() {
        val json = """
            {"updatedAt":1,
             "popup":{"id":"p1","title":"خبر","body":"سلام","url":"https://example.com","active":true},
             "notification":{"id":"n1","title":"","body":"قسمت جدید","url":"","active":true}}
        """.trimIndent()
        val result = parseAnnouncement(json)
        assertNotNull(result)
        assertEquals("p1", result!!.popup?.id)
        assertEquals("سلام", result.popup?.body)
        assertEquals("https://example.com", result.popup?.url)
        assertTrue(result.popup?.active == true)
        assertEquals("n1", result.notification?.id)
        assertEquals("قسمت جدید", result.notification?.body)
    }

    @Test
    fun ignoresEmptyOrBrokenMessages() {
        assertNull(parseAnnouncement("not json"))
        val result = parseAnnouncement("""{"popup":{"id":"p1","body":"","active":true},"notification":{"id":"","body":"x","active":true}}""")
        assertNotNull(result)
        assertNull(result!!.popup)
        assertNull(result.notification)
        val cleared = parseAnnouncement("""{"popup":{"id":"p1","body":"x","active":false}}""")
        assertEquals(false, cleared?.popup?.active)
        assertNull(cleared?.notification)
    }
}

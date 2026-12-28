package com.buffy.library.nativeapp

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.gson.JsonParser
import kotlinx.coroutines.CancellationException

// One message from the admin panel. Stored on the site at /announcement.json.
data class AnnouncementMessage(
    val id: String,
    val title: String,
    val body: String,
    val url: String,
    val active: Boolean,
)

data class Announcement(
    val popup: AnnouncementMessage?,
    val notification: AnnouncementMessage?,
)

internal fun parseAnnouncement(json: String): Announcement? = try {
    val root = JsonParser.parseString(json).asJsonObject
    fun message(name: String): AnnouncementMessage? {
        val obj = root.get(name)?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
        fun text(key: String) = obj.get(key)?.takeIf { it.isJsonPrimitive }?.asString.orEmpty().trim()
        val id = text("id")
        val body = text("body")
        if (id.isBlank() || body.isBlank()) return null
        return AnnouncementMessage(
            id = id,
            title = text("title"),
            body = body,
            url = text("url"),
            active = obj.get("active")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false,
        )
    }
    Announcement(message("popup"), message("notification"))
} catch (_: Exception) {
    null
}

internal suspend fun fetchAnnouncement(api: CatalogApi): Announcement? = try {
    api.request { announcement().use { requireNotNull(parseAnnouncement(it.string())) } }
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    null
}

internal object Announcements {
    private const val PREFS = "announcements"

    fun pendingPopup(context: Context, message: AnnouncementMessage?): AnnouncementMessage? {
        if (message == null || !message.active) return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return if (prefs.getString("seen_popup", "") == message.id) null else message
    }

    fun markPopupSeen(context: Context, id: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("seen_popup", id).apply()
    }

    // Returns the message once per user. A new message has a new id from the admin panel.
    fun takeNotification(context: Context, message: AnnouncementMessage?): AnnouncementMessage? {
        if (message == null || !message.active) return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString("shown_notification", "") == message.id) return null
        prefs.edit().putString("shown_notification", message.id).apply()
        return message
    }

    fun openUrl(context: Context, url: String): Boolean {
        if (!url.startsWith("http://") && !url.startsWith("https://")) return false
        return try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: Exception) {
            false
        }
    }
}

internal object AppNotifications {
    private const val CHANNEL = "mylip_messages"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL) != null) return
        manager.createNotificationChannel(
            NotificationChannel(
                CHANNEL,
                context.getString(R.string.notifications_channel),
                NotificationManager.IMPORTANCE_DEFAULT,
            )
        )
    }

    fun show(context: Context, message: AnnouncementMessage) {
        ensureChannel(context)
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val openUrl = message.url.startsWith("http://") || message.url.startsWith("https://")
        val intent = if (openUrl) {
            Intent(Intent.ACTION_VIEW, Uri.parse(message.url))
        } else {
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val pending = PendingIntent.getActivity(
            context, 1, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(message.title.ifBlank { context.getString(R.string.app_name) })
            .setContentText(message.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message.body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        manager.notify(message.id.hashCode(), notification)
    }
}

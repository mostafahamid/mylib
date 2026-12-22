package com.buffy.library.nativeapp

import android.app.Application
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

// Checks /announcement.json in the background and posts a notification for a new message.
class AnnouncementWorker(app: Application, params: WorkerParameters) : CoroutineWorker(app, params) {
    override suspend fun doWork(): Result {
        val fetched = fetchAnnouncement(CatalogApi.create()) ?: return Result.success()
        val context = applicationContext
        Announcements.takeNotification(context, fetched.notification)?.let { AppNotifications.show(context, it) }
        return Result.success()
    }
}

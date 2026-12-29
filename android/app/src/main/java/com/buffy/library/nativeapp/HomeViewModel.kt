package com.buffy.library.nativeapp

import android.app.Application
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

class HomeViewModel(app: Application) : AndroidViewModel(app) {
    private val api = CatalogApi.create()
    internal val media = TitleMedia(api)
    private val repo = CatalogRepository(api) { app.assets.open(it) }
    var catalog by mutableStateOf<Catalog?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var bundled by mutableStateOf(true)
        private set
    var failed by mutableStateOf(false)
        private set
    var selected by mutableStateOf<Title?>(null)
        private set
    var popup by mutableStateOf<AnnouncementMessage?>(null)
        private set
    private var pendingSelection: String? = null
    private val saved = app.getSharedPreferences("library", Application.MODE_PRIVATE)
    var favorites by mutableStateOf(saved.getStringSet("favorites", emptySet()).orEmpty().toSet())
        private set
    var details by mutableStateOf<Details?>(null)
        private set
    var detailError by mutableStateOf(false)
        private set
    private var selectedFromBundle = true
    var detailLoading by mutableStateOf(false)
        private set
    private var detailJob: Job? = null
    private var previewJob: Job? = null
    var previewLoading by mutableStateOf(false)
        private set
    var previewError by mutableStateOf(false)
        private set

    fun lookupPreview(title: Title) {
        if (title.id.isBlank() || title != selected || details?.trailer != null || previewLoading) return
        previewLoading = true
        previewError = false
        previewJob = viewModelScope.launch {
            try {
                val url = media.preview(title.id)
                if (url != null && selected == title) details = details?.copy(trailer = url)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                previewError = true
            } finally {
                if (kotlinx.coroutines.currentCoroutineContext()[Job]?.isActive == true) previewLoading = false
            }
        }
    }

    private val history = app.getSharedPreferences("history", Application.MODE_PRIVATE)
    var recent by mutableStateOf(emptyList<String>())
        private set
    var searches by mutableStateOf(saved.getString("queries", "").orEmpty().lines().filter { it.isNotBlank() })
        private set

    fun rememberQuery(query: String) {
        searches = if (query.isBlank()) emptyList() else (listOf(query) + searches).distinct().take(8)
        saved.edit().putString("queries", searches.joinToString("\n")).apply()
    }

    fun updateRecent() {
        recent = history.all.entries.filter { it.key.startsWith("time:") && it.value is Long }
            .sortedByDescending { it.value as Long }.map { it.key.removePrefix("time:") }.take(16)
    }
    fun lastPlayed(title: Title) = history.getString("last:" + title.name, null)
    fun progress(title: Title, episode: Episode): Long =
        history.getLong(title.name + " · " + episode.label, 0L)
    fun seen(title: Title, episode: Episode) = history.getBoolean("seen:" + title.name + " · " + episode.label, false)
    fun markSeen(title: Title, episode: Episode, seen: Boolean) {
        val key = title.name + " · " + episode.label
        val edit = history.edit().putBoolean("seen:" + key, seen)
        if (seen) {
            edit.remove(key)
            if (lastPlayed(title) == episode.label) edit.remove("time:" + title.name).remove("last:" + title.name)
        }
        edit.apply()
        updateRecent()
    }

    init { updateRecent(); refresh() }

    fun refresh() {
        if (loading) return
        checkAnnouncement()
        viewModelScope.launch {
            loading = true
            failed = false
            try {
                if (catalog == null) catalog = attempt { repo.bundled() }
                applyPendingSelection()
                val fresh = attempt { repo.refresh() }
                if (fresh != null) {
                    catalog = fresh
                    bundled = false
                    applyPendingSelection()
                } else failed = true
            } finally {
                loading = false
            }
        }
    }

    // A message from the admin panel shows as a popup once per user.
    private fun checkAnnouncement() {
        viewModelScope.launch {
            val message = attempt { fetchAnnouncement(api) }?.popup
            Announcements.pendingPopup(getApplication(), message)?.let { if (popup == null) popup = it }
        }
    }

    fun dismissPopup() {
        popup?.let { Announcements.markPopupSeen(getApplication(), it.id) }
        popup = null
    }

    // Restores the open details page after the activity is recreated or the app returns from the player.
    fun restoreSelection(key: String) {
        val title = catalog?.all?.firstOrNull { it.libraryKey == key }
        if (title != null) {
            if (selected == null) select(title)
        } else {
            pendingSelection = key
        }
    }

    private fun applyPendingSelection() {
        val key = pendingSelection ?: return
        val title = catalog?.all?.firstOrNull { it.libraryKey == key } ?: return
        pendingSelection = null
        if (selected == null) select(title)
    }

    fun toggleFavorite(title: Title) {
        val key = title.libraryKey
        favorites = if (key in favorites) favorites - key else favorites + key
        saved.edit().putStringSet("favorites", favorites).apply()
    }

    fun select(title: Title?) {
        if (selected !== title) selectedFromBundle = bundled
        detailJob?.cancel()
        previewJob?.cancel()
        previewLoading = false
        previewError = false
        details = null
        detailLoading = title != null
        detailError = false
        selected = title
        if (title == null) return
        detailJob = viewModelScope.launch {
            details = attempt { repo.details(title, selectedFromBundle) }
            detailError = details == null
            detailLoading = false
            if (details != null && details?.trailer == null) lookupPreview(title)
        }
    }

    private suspend fun <T> attempt(block: suspend () -> T): T? = try {
        block()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
}

package com.buffy.library.nativeapp

import android.app.Application
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

class HomeViewModel(app: Application) : AndroidViewModel(app) {
    private val repo = CatalogRepository(CatalogApi.create()) { app.assets.open(it) }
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

    init { refresh() }

    fun refresh() {
        if (loading) return
        viewModelScope.launch {
            loading = true
            failed = false
            try {
                if (catalog == null) catalog = attempt { repo.bundled() }
                val fresh = attempt { repo.refresh() }
                if (fresh != null) {
                    catalog = fresh
                    bundled = false
                } else failed = true
            } finally {
                loading = false
            }
        }
    }

    fun toggleFavorite(title: Title) {
        val key = title.libraryKey
        favorites = if (key in favorites) favorites - key else favorites + key
        saved.edit().putStringSet("favorites", favorites).apply()
    }

    fun select(title: Title?) {
        if (selected !== title) selectedFromBundle = bundled
        detailJob?.cancel()
        details = null
        detailLoading = title != null
        detailError = false
        selected = title
        if (title == null) return
        detailJob = viewModelScope.launch {
            details = attempt { repo.details(title, selectedFromBundle) }
            detailError = details == null
            detailLoading = false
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

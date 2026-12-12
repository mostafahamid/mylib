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
    var episodes by mutableStateOf<List<Episode>?>(null)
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

    fun select(title: Title?) {
        detailJob?.cancel()
        episodes = null
        selected = title
        if (title == null) return
        detailJob = viewModelScope.launch {
            episodes = attempt { repo.episodes(title, bundled) }.orEmpty()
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

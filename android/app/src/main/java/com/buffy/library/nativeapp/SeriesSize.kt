package com.buffy.library.nativeapp

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

internal fun versionFor(episode: Episode, label: String): Source? =
    episode.sources.firstOrNull { it.label == label && it.playable && !it.isStream }

@Composable
internal fun SeriesSize(media: TitleMedia, title: Title, details: Details, season: Int) {
    var expanded by rememberSaveable(season) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        TextButton({ expanded = !expanded }, contentPadding = PaddingValues(0.dp)) {
            Text(if (expanded) "بستن محاسبهٔ حجم" else "محاسبهٔ حجم فصل یا سریال")
        }
        if (!expanded) return@Column
        var all by rememberSaveable(season) { mutableStateOf(false) }
        val episodes = remember(details, season, all) {
            details.episodes.filter { (it.season ?: 0) > 0 && (all || it.season == season) }
        }
        val choices = remember(episodes) {
            episodes.flatMap { it.sources }.filter { it.playable && !it.isStream }.map { it.label }.distinct()
        }
        if (choices.isEmpty()) return@Column
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(!all, { all = false }, { Text("فصل $season") })
            FilterChip(all, { all = true }, { Text("کل سریال") })
        }
        var label by remember(choices) { mutableStateOf(choices.first()) }
        var open by remember { mutableStateOf(false) }
        var running by remember(episodes, label) { mutableStateOf(false) }
        var result by remember(episodes, label) { mutableStateOf("") }
        var failedColor by remember(episodes, label) { mutableStateOf(false) }
        val unavailableText = androidx.compose.ui.platform.LocalContext.current.getString(R.string.size_unavailable_total)
        Box {
            OutlinedButton({ open = true }) { Text("نسخه · $label ▾") }
            DropdownMenu(open, { open = false }, Modifier.heightIn(max = 300.dp)) {
                choices.forEach { version ->
                    DropdownMenuItem(text = { Text(version) }, onClick = { label = version; open = false })
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            FilledTonalButton({ running = !running; result = ""; failedColor = false }) { Text(if (running) "لغو" else "محاسبه") }
            Text(result, color = if (failedColor) Gold else Lilac, style = MaterialTheme.typography.bodySmall)
        }
        LaunchedEffect(running, episodes, label) {
            if (!running) return@LaunchedEffect
            var sum = 0L
            var found = 0
            var count = 0
            var unavailable = 0
            for (batch in episodes.chunked(4)) {
                val values = coroutineScope {
                    batch.map { episode ->
                        async { versionFor(episode, label)?.let { media.size(title, it) } }
                    }.awaitAll()
                }
                count += batch.size
                for (value in values) {
                    when (value) {
                        is SizeResult.Known -> { found++; sum += value.bytes }
                        SizeResult.ServerUnavailable -> unavailable++
                        else -> Unit
                    }
                }
                result = "بررسی $count از ${episodes.size} قسمت"
            }
            failedColor = false
            result = when {
                found == 0 && unavailable > 0 -> { failedColor = true; unavailableText }
                found == 0 -> { failedColor = true; "حجم نامشخص" }
                found == episodes.size -> "حجم کل · " + formatSize(sum)
                unavailable > 0 -> "حجم $found از ${episodes.size} قسمت · " + formatSize(sum) + " (${unavailable} قسمت خطا)"
                else -> "حجم $found از ${episodes.size} قسمت · " + formatSize(sum)
            }
            running = false
        }
    }
}

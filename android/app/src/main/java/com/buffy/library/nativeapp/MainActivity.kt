package com.buffy.library.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage

class MainActivity : ComponentActivity() {
    private val home by viewModels<HomeViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(
                background = Color(0xFF09111A), surface = Color(0xFF101D2D),
                primary = Color(0xFF79E8CE), secondaryContainer = Color(0xFF155D57),
                onSecondaryContainer = Color.White
            )) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    Home(home)
                }
            }
        }
    }
}

@Composable
private fun Home(home: HomeViewModel) {
    var series by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    val catalog = home.catalog
    val results = remember(catalog, series, query) {
        val titles = if (series) catalog?.series else catalog?.movies
        val term = query.trim().replace('ي', 'ی').replace('ك', 'ک')
        if (term.isEmpty()) titles.orEmpty()
        else titles.orEmpty().filter { it.name.contains(term, ignoreCase = true) }
    }
    Scaffold { insets ->
        Column(Modifier.padding(insets).padding(horizontal = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.app_name), Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
                TextButton(onClick = home::refresh, enabled = !home.loading) { Text("به‌روزرسانی") }
            }
            if (home.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (home.failed) Text(
                when {
                    catalog == null -> "دریافت فهرست ممکن نشد. دوباره تلاش کنید."
                    home.bundled -> "دریافت زنده ممکن نشد. فهرست همراه برنامه نمایش داده می‌شود."
                    else -> "به‌روزرسانی ممکن نشد. آخرین فهرست نمایش داده می‌شود."
                }, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall
            )
            OutlinedTextField(
                value = query, onValueChange = { query = it }, singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text("جستجو در عنوان‌ها") },
                trailingIcon = { if (query.isNotEmpty()) TextButton(onClick = { query = "" }) { Text("پاک") } }
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                FilterChip(!series, { series = false }, { Text(stringResource(R.string.movies)) })
                FilterChip(series, { series = true }, { Text(stringResource(R.string.series)) })
                if (catalog != null) Text("%,d عنوان".format(results.size), style = MaterialTheme.typography.labelMedium)
            }
            if (catalog != null && results.isEmpty()) Text("عنوانی پیدا نشد")
            key(series, query) {
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(140.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    contentPadding = PaddingValues(bottom = 20.dp)
                ) {
                    items(results, key = { it.index }) { title ->
                        Card(onClick = { home.select(title) }) {
                            Box(Modifier.fillMaxWidth().aspectRatio(0.7f), contentAlignment = Alignment.Center) {
                                Text(title.name, Modifier.padding(12.dp), maxLines = 4)
                                AsyncImage(
                                    model = title.posterUrl, contentDescription = null,
                                    contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()
                                )
                                if (title.rating > 0) Text(
                                    "★ ${title.rating}", Modifier.align(Alignment.TopStart)
                                        .background(Color(0xDC09111A)).padding(6.dp), color = Color(0xFFFFCF61)
                                )
                            }
                            Text(title.name, Modifier.padding(10.dp), minLines = 2, maxLines = 2,
                                overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
                        }
                    }
                }
            }
        }
    }
    home.selected?.let { PlaybackChoices(it, home) }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
private fun PlaybackChoices(title: Title, home: HomeViewModel) {
    val context = LocalContext.current
    val episodes = home.episodes
    AlertDialog(
        onDismissRequest = { home.select(null) },
        title = { Text(title.name, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            when {
                episodes == null -> CircularProgressIndicator()
                episodes.isEmpty() -> Column {
                    Text("نسخهٔ قابل پخشی دریافت نشد.")
                    TextButton(onClick = { home.select(title) }) { Text("تلاش دوباره") }
                }
                else -> LazyColumn(Modifier.heightIn(max = 430.dp)) {
                    episodes.forEach { episode ->
                        item { Text(episode.label, color = MaterialTheme.colorScheme.primary) }
                        items(episode.sources.size) { i ->
                            TextButton(
                                onClick = {
                                    context.startActivity(VideoPlayerActivity.intent(context, title.name, episode, i))
                                }, modifier = Modifier.fillMaxWidth()
                            ) { Text("▶  ${episode.sources[i].label}") }
                        }
                        item { HorizontalDivider(Modifier.padding(vertical = 8.dp)) }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { home.select(null) }) { Text("بستن") } }
    )
}

package com.buffy.library.nativeapp

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun DetailsScreen(home: HomeViewModel, title: Title, back: () -> Unit) {
    val details = home.details
    val context = LocalContext.current
    var revision by remember { mutableIntStateOf(0) }
    val lifecycle = (context as? MainActivity)?.lifecycle
    DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                revision++
                home.updateRecent()
            }
        }
        lifecycle?.addObserver(observer)
        onDispose { lifecycle?.removeObserver(observer) }
    }
    val last = remember(details, revision) { details?.episodes?.find { it.label == home.lastPlayed(title) } }
    val similar = remember(title, home.catalog) { home.catalog?.related(title).orEmpty() }
    val groups = remember(details) { details?.episodes.orEmpty().groupBy { it.season } }
    val seasons = groups.keys.filterNotNull().sortedBy { if (it == 0) Int.MAX_VALUE else it }
    var seasonChoice by rememberSaveable { mutableStateOf<Int?>(null) }
    val season = seasonChoice?.takeIf { it in seasons } ?: last?.season ?: seasons.firstOrNull()
    val episodes = groups[season].orEmpty()
    var episodeChoice by rememberSaveable(season, last?.label) { mutableIntStateOf(episodes.indexOfFirst { it == last }.coerceAtLeast(0)) }
    val episode = episodes.getOrNull(episodeChoice)
    var downloading by rememberSaveable(season, episodeChoice) { mutableStateOf<Int?>(null) }
    val source = downloading?.let { episode?.sources?.getOrNull(it) }
    if (source != null && episode != null) {
        DownloadSheet(DownloadTarget(title.name, episode, source)) { downloading = null }
    }

    Surface(Modifier.fillMaxSize()) {
        Box(Modifier.safeDrawingPadding()) {
            LazyColumn(Modifier.fillMaxSize().testTag("details"), contentPadding = PaddingValues(bottom = 32.dp)) {
                item {
                    Header(title, details, home)
                    if (details != null) {
                        val trailer = details.trailer
                        Button(
                            onClick = {
                                if (trailer != null) playPreview(context, title.name, trailer)
                                else home.lookupPreview(title)
                            },
                            enabled = trailer != null || home.previewError,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)
                                .testTag("title-trailer"),
                            shape = RoundedCornerShape(14.dp)
                        ) {
                            if (trailer != null) Icon(Icons.Default.PlayArrow, null)
                            Text(when {
                                trailer != null -> "پخش تیزر"
                                home.previewLoading -> "بررسی تیزر…"
                                home.previewError -> "بررسی دوبارهٔ تیزر"
                                else -> "تیزر موجود نیست"
                            })
                        }
                        Synopsis(details.synopsis.ifBlank { "برای این عنوان هنوز خلاصه‌ای ثبت نشده است." })
                        Extras(details)
                    }
                    if (last != null && last.sources.any { it.playable }) {
                        val savedAt = remember(title, last, revision) { home.progress(title, last) }
                        Button({ launchEpisode(context, title, last, details, null) },
                            Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
                            Text(if (savedAt >= ResumePolicy.MIN_SAVE_MS)
                                "ادامه از " + formatPlaybackTime(savedAt) + " · " + last.label
                            else "پخش · " + last.label)
                        }
                    }
                }
                when {
                    home.detailLoading -> item { LinearProgressIndicator(Modifier.fillMaxWidth().padding(24.dp)) }
                    home.detailError -> item {
                        CatalogError(stringResource(R.string.details_unavailable)) { home.select(title) }
                    }
                    !title.available -> item { Text("فعلاً لینک دانلودی برای این عنوان موجود نیست.", Modifier.padding(20.dp)) }
                    episode == null -> item { Text("برای این عنوان لینک امنی موجود نیست.", Modifier.padding(20.dp)) }
                    else -> {
                        if (season != null) {
                            item {
                                Subheading("فصل‌ها", if (details?.airDay.isNullOrBlank()) "" else "روز پخش · " + details?.airDay)
                                LazyRow(contentPadding = PaddingValues(horizontal = 16.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    items(seasons) { number ->
                                        FilterChip(
                                            selected = season == number,
                                            onClick = { seasonChoice = number },
                                            label = { Text(if (number == 0) "سایر نسخه‌ها" else "فصل $number") },
                                            modifier = Modifier.testTag("season-$number"),
                                            shape = CircleShape
                                        )
                                    }
                                }
                            }
                            if (season > 0 && details != null) item {
                                SeriesSize(home.media, title, details, season)
                            }
                            if (season > 0) item {
                                Subheading("قسمت‌ها", "%,d قسمت".format(episodes.size))
                                key(season) {
                                    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        itemsIndexed(episodes) { index, ep ->
                                            val active = episodeChoice == index
                                            Surface(
                                                onClick = { episodeChoice = index },
                                                shape = RoundedCornerShape(14.dp),
                                                color = if (active) Lilac else Panel,
                                                contentColor = if (active) Night else Color.White,
                                                modifier = Modifier.testTag("episode-" + ep.number)
                                            ) {
                                                Box(Modifier.size(54.dp, 48.dp), contentAlignment = Alignment.Center) {
                                                    Text((if (home.seen(title, ep)) "✓ " else "") + ep.number.toString(), style = MaterialTheme.typography.titleMedium)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        item {
                            val watched = remember(episode, revision) { home.seen(title, episode) }
                            TextButton({
                                home.markSeen(title, episode, !watched)
                                revision++
                            }, Modifier.padding(horizontal = 12.dp)) {
                                Text(if (watched) "✓ دیده‌ام · لغو علامت" else "علامت‌گذاری به‌عنوان دیده‌شده")
                            }
                        }
                        item { Subheading("لینک‌های دانلود و پخش", if (season != null) episode.label else "") }
                        itemsIndexed(episode.sources) { i, item ->
                            SourceRow(home.media, title, episode, item, i, details) { downloading = i }
                        }
                    }
                }
                if (similar.isNotEmpty()) item { Shelf("شبیه این عنوان", similar, home) }
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween) {
                IconButton(back, Modifier.background(Color(0xB0161421), CircleShape)) {
                    Icon(Icons.Default.KeyboardArrowRight, "بازگشت")
                }
                SaveButton(title, home)
            }
        }
    }
}

@Composable
private fun Header(title: Title, details: Details?, home: HomeViewModel) {
    Box(Modifier.fillMaxWidth().heightIn(min = 260.dp).background(Panel)) {
        Artwork(details?.backdrop ?: title.posterUrl, Modifier.matchParentSize())
        Box(Modifier.matchParentSize().background(Brush.verticalGradient(
            listOf(Night.copy(alpha = 0.2f), Night.copy(alpha = 0.68f), Night))))
        Row(Modifier.align(Alignment.BottomStart).padding(start = 16.dp, end = 16.dp, top = 100.dp),
            verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.width(108.dp).aspectRatio(0.7f).clip(RoundedCornerShape(14.dp)).background(Panel),
                contentAlignment = Alignment.Center) {
                Icon(Icons.Default.PlayArrow, null, tint = Lilac)
                Artwork(title.posterUrl, Modifier.matchParentSize())
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                val english = title.englishTitle
                val persian = title.persianTitle.takeIf { it.isNotBlank() && it != english }.orEmpty()
                Text(english, style = MaterialTheme.typography.titleLarge)
                if (persian.isNotBlank()) {
                    Text(persian, color = Color(0xFFE4DEEF), style = MaterialTheme.typography.titleMedium)
                } else if (details != null && details.originalName.isNotBlank() &&
                    !english.contains(details.originalName, ignoreCase = true)) {
                    Text(details.originalName, color = Muted, style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Rating(title.rating)
                    Text(listOfNotNull(title.kind, title.year.takeIf { it > 0 })
                        .joinToString("  •  "), color = Muted, style = MaterialTheme.typography.bodyMedium)
                }
                val genres = home.catalog?.genresFor(title).orEmpty()
                if (genres.isNotEmpty()) Text(genres.joinToString("، "), color = Lilac,
                    style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun Synopsis(text: String) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    var more by remember(text) { mutableStateOf(false) }
    Column(Modifier.padding(horizontal = 16.dp).padding(top = 16.dp)) {
        Text(text, color = Muted, maxLines = if (expanded) Int.MAX_VALUE else 3,
            style = MaterialTheme.typography.bodyMedium, overflow = TextOverflow.Ellipsis,
            onTextLayout = { if (!expanded) more = it.hasVisualOverflow })
        if (more || expanded) Text(if (expanded) "کمتر" else "ادامهٔ داستان", color = Lilac,
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier.clickable { expanded = !expanded }.padding(vertical = 8.dp))
    }
}

@Composable
private fun Subheading(label: String, caption: String) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Text(caption, color = Lilac, style = MaterialTheme.typography.bodySmall)
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
private fun SourceRow(media: TitleMedia, title: Title, episode: Episode, source: Source, index: Int, details: Details?, download: () -> Unit) {
    val context = LocalContext.current

    Surface(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 5.dp),
        color = Panel, shape = RoundedCornerShape(18.dp)) {
        Column(Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(source.label, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                source.extension?.let {
                    Text(it.uppercase(), color = Lilac, style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.background(Lilac.copy(alpha = .1f), CircleShape)
                            .padding(horizontal = 9.dp, vertical = 3.dp))
                }
            }
            if (!source.isStream && source.playable) {
                var retry by remember(source.url) { mutableIntStateOf(0) }
                var size by remember(source.url, retry) { mutableStateOf<String?>(null) }
                var failed by remember(source.url, retry) { mutableStateOf(false) }
                LaunchedEffect(source.url, retry) {
                    failed = false
                    size = null
                    when (val result = media.size(title, source)) {
                        is SizeResult.Known -> size = formatSize(result.bytes)
                        SizeResult.Unknown -> {
                            failed = true
                            size = context.getString(R.string.size_unknown)
                        }
                        SizeResult.ServerUnavailable -> {
                            failed = true
                            size = context.getString(R.string.size_unavailable)
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(size ?: "بررسی حجم…", color = if (failed) Gold else Muted,
                        style = MaterialTheme.typography.bodySmall)
                    if (failed) TextButton({ retry++ }) { Text("تلاش دوباره") }
                }
            }
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (source.playable) FilledTonalButton(
                    onClick = {
                        launchEpisode(context, title, episode, details, source)
                    }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(6.dp)
                ) {
                    Icon(Icons.Default.PlayArrow, null, Modifier.size(19.dp))
                    Text("پخش")
                }
                Button(onClick = download, modifier = Modifier.weight(1f).testTag("download-$index"),
                    contentPadding = PaddingValues(6.dp)) {
                    Icon(painterResource(R.drawable.ic_download), null, Modifier.size(18.dp))
                    Spacer(Modifier.width(5.dp))
                    Text("دانلود")
                }
                TextButton({ context.copyLink(source) }, Modifier.testTag("copy-$index"),
                    contentPadding = PaddingValues(4.dp)) {
                    Icon(painterResource(R.drawable.ic_copy), null, modifier = Modifier.size(17.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("کپی لینک")
                }
            }
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
private fun launchEpisode(context: android.content.Context, title: Title, episode: Episode, details: Details?, source: Source?) {
    val playable = episode.copy(sources = episode.sources.filter { it.playable })
    val intent = VideoPlayerActivity.intent(context, title.name, playable, source?.let { playable.sources.indexOf(it) }?.coerceAtLeast(0) ?: 0)
    val queue = details?.episodes.orEmpty().dropWhile { it != episode }.drop(1)
        .filter { (it.season ?: 0) > 0 }
        .map { it.copy(sources = it.sources.filter { src -> src.playable }) }.filter { it.sources.isNotEmpty() }
    if ((episode.season ?: 0) > 0 && queue.isNotEmpty()) {
        // Keep long series out of the Binder transaction.
        context.getSharedPreferences("queue", 0).edit().putString("next", com.google.gson.Gson().toJson(queue)).apply()
        intent.putExtra("seriesQueue", true)
    }
    intent.putExtra("introEnd", details?.introEnd ?: 0)
    context.startActivity(intent)
}

@Composable
private fun Extras(details: Details) {
    val info = listOfNotNull(
        details.status.takeIf { it.isNotBlank() },
        details.next.takeIf { it.isNotBlank() }?.let { "قسمت بعد · $it" },
        details.runtime.takeIf { it > 0 }?.let { "$it دقیقه" },
        details.directors.takeIf { it.isNotEmpty() }?.let { "کارگردان · " + it.joinToString("، ") }
    )
    if (info.isNotEmpty()) Text(info.joinToString("    "), Modifier.padding(16.dp), color = Lilac)
    if (details.cast.isNotEmpty()) {
        Subheading("بازیگران", "")
        LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp), contentPadding = PaddingValues(horizontal = 16.dp)) {
            items(details.cast) { (name, image) ->
                Column(Modifier.width(90.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    if (image != null) Artwork(image, Modifier.size(72.dp).clip(CircleShape).background(Panel))
                    else Box(Modifier.size(72.dp).background(Panel, CircleShape), contentAlignment = Alignment.Center) {
                        Text(name.take(1), style = MaterialTheme.typography.titleLarge, color = Lilac)
                    }
                    Text(name, maxLines = 2, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}

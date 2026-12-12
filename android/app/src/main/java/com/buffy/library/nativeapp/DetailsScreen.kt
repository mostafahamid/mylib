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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun DetailsScreen(home: HomeViewModel, title: Title, back: () -> Unit) {
    val details = home.details
    val groups = remember(details) { details?.episodes.orEmpty().groupBy { it.season } }
    val seasons = groups.keys.filterNotNull().sortedBy { if (it == 0) Int.MAX_VALUE else it }
    var seasonChoice by rememberSaveable { mutableStateOf<Int?>(null) }
    val season = seasonChoice?.takeIf { it in seasons } ?: seasons.firstOrNull()
    val episodes = groups[season].orEmpty()
    var episodeChoice by rememberSaveable(season) { mutableIntStateOf(0) }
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
                    if (details != null && details.synopsis.isNotBlank()) Synopsis(details.synopsis)
                }
                when {
                    home.detailLoading -> item { LinearProgressIndicator(Modifier.fillMaxWidth().padding(24.dp)) }
                    home.detailError -> item {
                        Column(Modifier.padding(20.dp)) {
                            Text("اطلاعات این عنوان دریافت نشد.")
                            TextButton({ home.select(title) }) { Text("تلاش دوباره") }
                        }
                    }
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
                                                    Text(ep.number.toString(), style = MaterialTheme.typography.titleMedium)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        item { Subheading("لینک‌های دانلود و پخش", if (season != null) episode.label else "") }
                        itemsIndexed(episode.sources) { i, item ->
                            SourceRow(title, episode, item, i) { downloading = i }
                        }
                    }
                }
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
                Text(title.name, style = MaterialTheme.typography.titleLarge)
                if (details != null && details.originalName.isNotBlank() &&
                    !title.name.contains(details.originalName, ignoreCase = true)) {
                    Text(details.originalName, color = Muted, style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Rating(title.rating)
                    Text(listOfNotNull(if (title.series) "سریال" else "فیلم", title.year.takeIf { it > 0 })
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
private fun SourceRow(title: Title, episode: Episode, source: Source, index: Int, download: () -> Unit) {
    val context = LocalContext.current
    val playable = remember(episode) { episode.copy(sources = episode.sources.filter { it.playable }) }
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
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (source.playable) FilledTonalButton(
                    onClick = {
                        context.startActivity(VideoPlayerActivity.intent(context, title.name, playable, playable.sources.indexOf(source)))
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
                IconButton({ context.copyLink(source) }, Modifier.testTag("copy-$index")) {
                    Icon(painterResource(R.drawable.ic_copy), "کپی لینک " + source.label, tint = Lilac)
                }
            }
        }
    }
}

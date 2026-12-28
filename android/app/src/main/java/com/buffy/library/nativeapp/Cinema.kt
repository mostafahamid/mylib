package com.buffy.library.nativeapp

import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
private fun inForeground(): Boolean {
    val lifecycle = (LocalContext.current as? MainActivity)?.lifecycle
    var active by remember(lifecycle) { mutableStateOf(lifecycle?.currentState == Lifecycle.State.RESUMED) }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { owner, _ ->
            active = owner.lifecycle.currentState == Lifecycle.State.RESUMED
        }
        lifecycle?.addObserver(observer)
        onDispose { lifecycle?.removeObserver(observer) }
    }
    return active
}

@Composable
internal fun Spotlight(catalog: Catalog, home: HomeViewModel) {
    val context = LocalContext.current
    val features = catalog.featured
    val pager = rememberPagerState { features.size }
    val scope = rememberCoroutineScope()
    var paused by rememberSaveable {
        mutableStateOf(Settings.Global.getFloat(context.contentResolver,
            Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f)
    }
    val animate = inForeground() && !paused
    LaunchedEffect(animate, pager.settledPage, pager.isScrollInProgress, features.size) {
        if (!animate || features.size < 2 || pager.isScrollInProgress) return@LaunchedEffect
        delay(10500)
        // Run in the composition scope so the scroll does not cancel itself.
        scope.launch { pager.animateScrollToPage((pager.currentPage + 1) % features.size) }
    }
    HorizontalPager(pager, modifier = Modifier.fillMaxWidth()) { i ->
        val feature = features[i]
        val title = feature.title
        val zoom = remember(feature) { Animatable(1f) }
        LaunchedEffect(animate, pager.settledPage, feature) {
            if (i != pager.settledPage) zoom.snapTo(1f)
            else if (animate) zoom.animateTo(1.07f, tween(10500, easing = LinearEasing))
        }
        Box(Modifier.fillMaxWidth().clipToBounds().testTag("feature-$i")) {
            Box(Modifier.fillMaxWidth().height(300.dp).coverBackground(title.index)
                .clickable { home.select(title) }) {
                Artwork(feature.backdrop ?: title.posterUrl, Modifier.matchParentSize().graphicsLayer {
                    scaleX = zoom.value
                    scaleY = zoom.value
                })
                Box(Modifier.matchParentSize().background(Brush.verticalGradient(
                    0f to Color.Transparent, .44f to Night.copy(alpha = .08f), .82f to Night.copy(alpha = .84f), 1f to Night)))
            }
            Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 178.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(Modifier.size(26.dp, 2.dp).background(Lilac))
                    Text("انتخاب مای‌لیپ", style = MaterialTheme.typography.labelLarge, color = Lilac)
                }
                val heroEn = feature.original.ifBlank { feature.displayName }
                val heroFa = feature.displayName.takeIf { it != heroEn }.orEmpty()
                Text(heroEn, style = MaterialTheme.typography.headlineSmall, fontSize = 32.sp,
                    lineHeight = 44.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (heroFa.isNotBlank()) {
                    Text(heroFa, color = Color(0xFFE4DEEF), style = MaterialTheme.typography.titleMedium,
                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 7.dp)) {
                    Rating(title.rating)
                    Text((listOfNotNull(title.kind, title.year.takeIf { it > 0 }) + catalog.genresFor(title).take(2))
                        .joinToString("  ·  "), Modifier.padding(start = 6.dp),
                        style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (feature.story.isNotBlank()) Text(feature.story, color = Color(0xFFE1DCEB),
                    maxLines = 3, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    feature.preview?.let { preview ->
                        Button({ playPreview(context, feature.displayName, preview) },
                            Modifier.weight(1f).heightIn(min = 48.dp).testTag("feature-preview-$i"),
                            contentPadding = PaddingValues(5.dp), shape = RoundedCornerShape(14.dp)) {
                            Icon(Icons.Default.PlayArrow, null, Modifier.size(20.dp))
                            Text("پخش تیزر")
                        }
                    }
                    FilledTonalButton({ home.select(title) }, Modifier.weight(1.25f).heightIn(min = 48.dp),
                        shape = RoundedCornerShape(14.dp), contentPadding = PaddingValues(5.dp)) {
                        Text("جزئیات و دانلود")
                    }
                    SaveButton(title, home)
                }
            }
        }
    }
    if (features.size > 1) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center) {
        features.forEachIndexed { i, item ->
            val current = pager.currentPage == i
            Box(Modifier.size(34.dp, 46.dp).semantics { contentDescription = item.displayName }
                .clickable { scope.launch { pager.animateScrollToPage(i) } }, contentAlignment = Alignment.Center) {
                Box(Modifier.size(if (current) 30.dp else 13.dp, 4.dp)
                    .background(if (current) Lilac else Color(0xFF565160), CircleShape))
            }
        }
        IconButton({ paused = !paused }) {
            if (paused) Icon(Icons.Default.PlayArrow, "شروع اسلایدها", Modifier.size(18.dp), tint = Muted)
            else Row(Modifier.semantics { contentDescription = "توقف اسلایدها" },
                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                repeat(2) { Box(Modifier.size(3.dp, 13.dp).background(Muted, CircleShape)) }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun TrailerShelf(clips: List<Feature>) {
    val context = LocalContext.current
    val active = inForeground()
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text("تیزرهای منتخب", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
        Text("برای پیش‌نمایش نگه دار", style = MaterialTheme.typography.labelSmall, color = Muted)
    }
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 5.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        items(clips, key = { it.title.index }) { clip ->
            val url = clip.preview ?: return@items
            val interaction = remember { MutableInteractionSource() }
            val held by interaction.collectIsPressedAsState()
            val hovered by interaction.collectIsHoveredAsState()
            var preview by remember(url) { mutableStateOf(false) }
            LaunchedEffect(active, held, hovered, url) {
                preview = false
                if (active && (held || hovered)) {
                    delay(550)
                    preview = true
                }
            }
            Box(Modifier.width(232.dp).aspectRatio(16f / 9f).clip(RoundedCornerShape(16.dp))
                .coverBackground(clip.title.index).testTag("clip-" + clip.title.index)
                .combinedClickable(
                    interactionSource = interaction, indication = LocalIndication.current,
                    onClickLabel = "پخش تیزر", onLongClickLabel = "پیش‌نمایش بی‌صدا",
                    onLongClick = { preview = true },
                    onClick = { preview = false; playPreview(context, clip.displayName, url) }
                )) {
                Artwork(clip.backdrop ?: clip.title.posterUrl, Modifier.matchParentSize())
                if (active && preview && (held || hovered)) MutedClip(url, Modifier.matchParentSize())
                Box(Modifier.matchParentSize().background(Brush.verticalGradient(
                    listOf(Color.Transparent, Color.Transparent, Color.Black.copy(alpha = .82f)))))
                Row(Modifier.align(Alignment.BottomStart).padding(10.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Default.PlayArrow, null, Modifier.size(30.dp)
                        .background(Color.Black.copy(alpha = .45f), CircleShape)
                        .border(1.dp, Color.White.copy(alpha = .6f), CircleShape).padding(5.dp))
                    Text(clip.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
private fun MutedClip(url: String, modifier: Modifier) {
    val context = LocalContext.current
    val player = remember(url) {
        ExoPlayer.Builder(context).build().apply {
            volume = 0f
            setMediaItem(MediaItem.fromUri(url))
            prepare()
            playWhenReady = true
        }
    }
    DisposableEffect(player) { onDispose { player.release() } }
    AndroidView(factory = { PlayerView(it).apply { useController = false } },
        modifier = modifier, update = { it.player = player })
}

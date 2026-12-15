package com.buffy.library.nativeapp

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay

// Keep individual covers recognizable by color when a poster host is offline.
private fun Modifier.coverBackground(index: Int) = drawBehind {
    val tint = Color.hsl(202f + (index * 47 % 140), 0.53f, 0.40f)
    val origin = Offset(size.width * 0.28f, size.height * 0.26f)
    drawRect(Brush.radialGradient(listOf(tint, Panel), origin, size.maxDimension * 0.85f))
    for (ring in 1..5) {
        drawCircle(Color.White.copy(alpha = 0.065f), size.minDimension * (0.25f + ring * 0.1f),
            origin, style = Stroke(width = size.minDimension * 0.025f))
    }
}

@Composable
internal fun Artwork(url: String?, modifier: Modifier) {
    var fallback by remember(url) { mutableStateOf(false) }
    val tmdb = "https://image.tmdb.org/"
    val image = if (fallback && url?.startsWith(tmdb) == true)
        "https://wsrv.nl/?url=" + url.removePrefix("https://") + "&output=webp" else url
    AsyncImage(
        model = image, contentDescription = null, contentScale = ContentScale.Crop,
        modifier = modifier, onError = { fallback = true }
    )
}

@Composable
internal fun Rating(value: Double, modifier: Modifier = Modifier) {
    if (value > 0) Row(
        modifier.background(Color(0xD60B0913), CircleShape).padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        Icon(Icons.Default.Star, null, tint = Gold, modifier = Modifier.size(14.dp))
        Text(value.toString(), fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun SaveButton(title: Title, home: HomeViewModel) {
    val saved = title.libraryKey in home.favorites
    IconButton({ home.toggleFavorite(title) }, Modifier.background(Color(0xAD15121E), CircleShape)) {
        Icon(if (saved) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
            if (saved) "حذف از علاقه‌مندی" else "افزودن به علاقه‌مندی",
            tint = if (saved) Color(0xFFFF729F) else Color.White)
    }
}

@Composable
internal fun Discover(catalog: Catalog, home: HomeViewModel, navigate: (Tab) -> Unit) {
    val lifecycle = (LocalContext.current as? MainActivity)?.lifecycle
    DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) home.updateRecent()
        }
        lifecycle?.addObserver(observer)
        onDispose { lifecycle?.removeObserver(observer) }
    }
    val recent = remember(catalog, home.recent) {
        home.recent.mapNotNull { name -> catalog.all.firstOrNull { it.name == name } }
    }
    val picks = remember(catalog, recent, home.favorites) {
        val watched = recent + catalog.all.filter { it.libraryKey in home.favorites }
        val dates = catalog.all.sortedByDescending { it.updated }
        listOf(
            "ادامهٔ تماشا" to recent,
            "پیشنهاد برای تو" to watched.firstOrNull()?.let { catalog.related(it) }.orEmpty().filterNot { it in watched },
            "تازه اضافه‌شده" to dates.filter { it.updated > 0 }.take(16),
            "قسمت‌های تازه" to dates.filter { it.episodes > 0 && it.updated > 0 }.take(16),
            "دوبلهٔ فارسی" to catalog.movies.filter { it.flags and 16 != 0 }.take(16),
            "امتیاز بالای ۸" to catalog.all.filter { it.rating > 8 }.take(16),
            "کالکشن‌ها" to catalog.extras.filter { it.type == 4 }.take(16)
        ).filter { it.second.isNotEmpty() }
    }
    val trending = remember(catalog) {
        (catalog.movies + catalog.series).filter { it.matches(30) }.sortedByDescending { it.rating }.take(18)
    }
    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
        catalog.release?.let { (version, url) ->
            item {
                val context = LocalContext.current
                val installed = remember { context.packageManager.getPackageInfo(context.packageName, 0).versionName }
                if (version != installed) TextButton(onClick = {
                    runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))) }
                }, modifier = Modifier.fillMaxWidth()) { Text("نسخهٔ منتشرشدهٔ MyLip · $version ↗") }
            }
        }
        if (catalog.featured.isNotEmpty()) item {
            val pager = rememberPagerState { catalog.featured.size }
            LaunchedEffect(pager, catalog.featured.size) {
                while (catalog.featured.size > 1) {
                    delay(7000)
                    if (!pager.isScrollInProgress) pager.animateScrollToPage((pager.currentPage + 1) % catalog.featured.size)
                }
            }
            HorizontalPager(pager, contentPadding = PaddingValues(horizontal = 16.dp), pageSpacing = 10.dp) { i ->
                val feature = catalog.featured[i]
                val title = feature.title
                Box(
                    Modifier.fillMaxWidth().height(286.dp).clip(RoundedCornerShape(24.dp))
                        .coverBackground(title.index)
                        .clickable { home.select(title) }.testTag("feature-$i")
                ) {
                    Artwork(feature.backdrop ?: title.posterUrl, Modifier.matchParentSize())
                    Box(Modifier.matchParentSize().background(Brush.verticalGradient(
                        listOf(Color(0x28000000), Color(0x2608040F), Color(0xF510091F)))))
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                        SaveButton(title, home)
                        Rating(title.rating)
                    }
                    Column(Modifier.align(Alignment.BottomStart).padding(18.dp)) {
                        Text(feature.displayName, style = MaterialTheme.typography.headlineSmall,
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text((listOf(title.year.toString()) + catalog.genresFor(title).take(3)).joinToString("  •  "),
                            style = MaterialTheme.typography.bodySmall, maxLines = 1)
                        Spacer(Modifier.height(10.dp))
                        Button(onClick = { home.select(title) }, contentPadding = PaddingValues(horizontal = 16.dp)) {
                            Icon(Icons.Default.PlayArrow, null, Modifier.size(20.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("تماشا و دانلود")
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally)) {
                repeat(catalog.featured.size) { i ->
                    val current = pager.currentPage == i
                    Box(Modifier.size(if (current) 22.dp else 6.dp, 6.dp)
                        .background(if (current) Lilac else Color(0xFF474254), CircleShape))
                }
            }
        }
        picks.take(2).forEach { (name, titles) -> item { Shelf(name, titles, home) } }
        if (catalog.anime.isNotEmpty()) item {
            Shelf("انیمه", catalog.anime.filter { it.type == 2 }.take(16), home) { navigate(Tab.Anime) }
        }
        item {
            Shelf("انیمیشن", catalog.anime.filter { it.type == 3 }.take(16), home) { navigate(Tab.Anime) }
        }
        if (trending.isNotEmpty()) item { Shelf("محبوب این هفته", trending, home) }
        item { Shelf("تازه‌ترین فیلم‌ها", catalog.movies.take(16), home) { navigate(Tab.Movies) } }
        picks.drop(2).forEach { (name, titles) -> item { Shelf(name, titles, home) } }
        item { Shelf("تازه‌ترین سریال‌ها", catalog.series.take(16), home) { navigate(Tab.Series) } }
    }
}

@Composable
internal fun Shelf(name: String, titles: List<Title>, home: HomeViewModel, more: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 6.dp).heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(4.dp, 18.dp).background(Lilac, CircleShape))
        Text(name, Modifier.weight(1f).padding(start = 8.dp), style = MaterialTheme.typography.titleMedium)
        if (more != null) TextButton(more) {
            Text("همه")
            Icon(Icons.Default.KeyboardArrowLeft, null)
        }
    }
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        items(titles, key = { it.index }) { title ->
            PosterCard(title, home, Modifier.width(132.dp))
        }
    }
}

@Composable
private fun PosterCard(title: Title, home: HomeViewModel, modifier: Modifier = Modifier) {
    Column(modifier.clip(RoundedCornerShape(14.dp)).background(Panel)
        .clickable { home.select(title) }.testTag("title-" + title.index)) {
        Box(Modifier.fillMaxWidth().aspectRatio(0.7f)
            .coverBackground(title.index), contentAlignment = Alignment.Center) {
            Icon(Icons.Default.PlayArrow, null, tint = Lilac.copy(alpha = 0.6f), modifier = Modifier.size(42.dp))
            Artwork(title.posterUrl, Modifier.matchParentSize())
            Rating(title.rating, Modifier.align(Alignment.TopEnd).padding(7.dp))
            val badges = listOfNotNull(title.quality.takeIf { it.isNotBlank() },
                "دوبله".takeIf { title.flags and 16 != 0 }).joinToString(" · ")
            if (badges.isNotEmpty()) Text(badges,
                Modifier.align(Alignment.BottomStart).padding(6.dp)
                    .background(Color(0xDB171127), CircleShape).padding(horizontal = 8.dp, vertical = 3.dp),
                color = Color.White, style = MaterialTheme.typography.labelSmall)
            if (title.libraryKey in home.favorites) Icon(
                Icons.Default.Favorite, "ذخیره شده", tint = Color(0xFFFF729F),
                modifier = Modifier.align(Alignment.TopStart).padding(7.dp).size(20.dp)
            )
        }
        Text(title.name, Modifier.padding(start = 10.dp, end = 10.dp, top = 9.dp), minLines = 2, maxLines = 2,
            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall, lineHeight = 21.sp)
        Text(listOfNotNull(title.kind, title.year.takeIf { it > 0 }).joinToString("  •  "),
            color = Muted, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun Choice(label: String, options: Map<String, String>, selected: String, change: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(selected != "", { open = true }, { Text(options[selected] ?: label) }, shape = CircleShape)
        DropdownMenu(open, { open = false }, Modifier.heightIn(max = 320.dp)) {
            DropdownMenuItem(text = { Text("همه · $label") }, onClick = { change(""); open = false })
            options.forEach { (value, text) ->
                DropdownMenuItem(text = { Text(text) }, onClick = { change(value); open = false })
            }
        }
    }
}

@Composable
internal fun Browse(catalog: Catalog, home: HomeViewModel, tab: Tab, query: String?, onQuery: (String) -> Unit) {
    var genre by rememberSaveable { mutableIntStateOf(-1) }
    var year by rememberSaveable { mutableStateOf("") }
    var rating by rememberSaveable { mutableStateOf("") }
    var language by rememberSaveable { mutableStateOf("") }
    var quality by rememberSaveable { mutableStateOf("") }
    var country by rememberSaveable { mutableStateOf("") }
    var sort by rememberSaveable { mutableStateOf("") }
    var type by rememberSaveable { mutableStateOf("") }
    val titles = when {
        query != null || tab == Tab.Saved -> catalog.all
        tab == Tab.Movies -> catalog.movies
        tab == Tab.Anime -> catalog.anime
        else -> catalog.series
    }
    val years = remember(catalog) {
        catalog.all.map { it.year }.filter { it > 0 }.distinct().sortedDescending().associate { it.toString() to it.toString() }
    }
    val countries = remember(catalog) {
        catalog.all.flatMap { it.countries.split(",") }.filter { it.isNotEmpty() }.distinct()
            .associateWith { java.util.Locale("", it).getDisplayCountry(java.util.Locale("fa")) }
            .toList().sortedBy { it.second }.toMap()
    }
    val saved = if (tab == Tab.Saved && query == null) home.favorites else null
    val filters = listOf(genre, year, rating, language, quality, country, sort, type, query, saved)
    val results by produceState<List<Title>?>(null, catalog, tab, filters) {
        if (!query.isNullOrBlank()) delay(120)
        value = withContext(Dispatchers.Default) {
            val bits = (quality.toIntOrNull() ?: 0) or (language.toIntOrNull() ?: 0)
            val minimum = rating.toDoubleOrNull() ?: 0.0
            val subset = titles.filter {
                it.matches(genre) && (saved == null || it.libraryKey in saved) &&
                    (year.isEmpty() || it.year.toString() == year) &&
                    (type.isEmpty() || it.type.toString() == type) &&
                    (country.isEmpty() || country in it.countries.split(",")) &&
                    it.rating >= minimum && (it.flags and bits) == bits
            }
            findTitles(subset, query.orEmpty(), sort)
        }
    }
    Column {
        if (query == "" && home.searches.isNotEmpty()) LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(home.searches) { term -> AssistChip({ onQuery(term) }, { Text(term) }) }
            item { TextButton({ home.rememberQuery("") }) { Text("پاک کردن") } }
        }
        if (saved == null) LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (tab == Tab.Anime && query == null) item {
                Choice("نوع", mapOf("2" to "انیمه", "3" to "انیمیشن"), type) { type = it }
            }
            item {
                Choice("ژانر", catalog.genres.filterKeys { it >= 0 }.mapKeys { it.key.toString() },
                    genre.takeIf { it >= 0 }?.toString().orEmpty()) { genre = it.toIntOrNull() ?: -1 }
            }
            item { Choice("زبان", mapOf("16" to "دوبله", "32" to "زیرنویس‌دار", "64" to "چسبیده"), language) { language = it } }
            item { Choice("کیفیت", mapOf("1" to "4K", "2" to "1080p", "4" to "720p", "8" to "480p"), quality) { quality = it } }
            item { Choice("سال", years, year) { year = it } }
            item { Choice("حداقل امتیاز", (5..9).associate { it.toString() to "$it+" }, rating) { rating = it } }
            if (countries.isNotEmpty()) item { Choice("کشور", countries, country) { country = it } }
            item { Choice("مرتب‌سازی", listOf("امتیاز", "محبوبیت", "تازه‌ها").associateWith { it }, sort) { sort = it } }
        }
        val rows = results
        if (rows == null) LinearProgressIndicator(Modifier.fillMaxWidth()) else {
            Text("%,d عنوان".format(rows.size), style = MaterialTheme.typography.bodySmall,
                color = Muted, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            if (rows.isEmpty()) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(if (saved != null) "با لمس قلب، فیلم یا سریال را اینجا ذخیره کنید." else "عنوانی پیدا نشد", color = Muted)
            }
            key(filters) {
                LazyVerticalGrid(columns = GridCells.Adaptive(144.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp)) {
                    items(rows, key = { it.index }) { PosterCard(it, home) }
                }
            }
        }
    }
}

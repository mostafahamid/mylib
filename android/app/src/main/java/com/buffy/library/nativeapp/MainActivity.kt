package com.buffy.library.nativeapp

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

class MainActivity : ComponentActivity() {
    private val home by viewModels<HomeViewModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        savedInstanceState?.getString("selected_key")?.let(home::restoreSelection)
        AppNotifications.ensureChannel(this)
        requestNotificationPermission()
        scheduleAnnouncementCheck()
        enableEdgeToEdge()
        setContent { LibraryTheme { Library(home) } }
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 10)
        }
    }

    // Checks the admin message file now and then once an hour in the background.
    private fun scheduleAnnouncementCheck() {
        val work = WorkManager.getInstance(this)
        work.enqueueUniquePeriodicWork(
            "mylip-announcements",
            ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<AnnouncementWorker>(1, TimeUnit.HOURS).build()
        )
        work.enqueueUniqueWork(
            "mylip-announcements-now",
            ExistingWorkPolicy.KEEP,
            OneTimeWorkRequestBuilder<AnnouncementWorker>().build()
        )
    }

    override fun onSaveInstanceState(outState: Bundle) {
        home.selected?.let { outState.putString("selected_key", it.libraryKey) }
        super.onSaveInstanceState(outState)
    }
}

internal val Night = Color(0xFF0B0A13)
internal val Panel = Color(0xFF1D1B2C)
internal val Lilac = Color(0xFFC4A3FF)
internal val Muted = Color(0xFFBBB7CE)
internal val Gold = Color(0xFFFFCF68)
private val vazir = FontFamily(Font(R.font.vazir_regular), Font(R.font.vazir_bold, FontWeight.Bold))

@Composable
internal fun LibraryTheme(content: @Composable () -> Unit) {
    val type = Typography()
    MaterialTheme(
        colorScheme = darkColorScheme(
            background = Night, surface = Night, surfaceVariant = Panel,
            onBackground = Color.White, onSurface = Color.White, onSurfaceVariant = Muted,
            primary = Lilac, onPrimary = Color(0xFF32175D), outline = Color(0xFF534D69),
            secondaryContainer = Color(0xFF483270), onSecondaryContainer = Color.White
        ),
        typography = Typography(
            headlineSmall = type.headlineSmall.copy(fontFamily = vazir, fontWeight = FontWeight.Bold),
            titleLarge = type.titleLarge.copy(fontFamily = vazir, fontWeight = FontWeight.Bold),
            titleMedium = type.titleMedium.copy(fontFamily = vazir, fontWeight = FontWeight.Bold),
            titleSmall = type.titleSmall.copy(fontFamily = vazir, fontWeight = FontWeight.Bold),
            bodyLarge = type.bodyLarge.copy(fontFamily = vazir),
            bodyMedium = type.bodyMedium.copy(fontFamily = vazir),
            bodySmall = type.bodySmall.copy(fontFamily = vazir),
            labelLarge = type.labelLarge.copy(fontFamily = vazir, fontWeight = FontWeight.Bold),
            labelMedium = type.labelMedium.copy(fontFamily = vazir),
            labelSmall = type.labelSmall.copy(fontFamily = vazir)
        )
    ) {
        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl, content = content)
    }
}

internal enum class Tab(val label: String) {
    Home("خانه"), Movies("فیلم"), Series("سریال"), Anime("انیمه"), Saved("علاقه‌مندی"), Downloads("دانلودها")
}

@Composable
private fun Library(home: HomeViewModel) {
    var tab by rememberSaveable { mutableStateOf(Tab.Home) }
    var searching by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    val screenState = rememberSaveableStateHolder()
    fun navigate(next: Tab) {
        tab = next
        searching = false
        query = ""
    }
    val selected = home.selected
    val context = LocalContext.current
    val popup = home.popup
    if (popup != null) {
        val hasLink = popup.url.startsWith("http://") || popup.url.startsWith("https://")
        AlertDialog(
            onDismissRequest = home::dismissPopup,
            containerColor = Panel,
            title = if (popup.title.isBlank()) null else { { Text(popup.title, style = MaterialTheme.typography.titleMedium) } },
            text = { Text(popup.body, style = MaterialTheme.typography.bodyMedium) },
            confirmButton = {
                if (hasLink) TextButton(onClick = { Announcements.openUrl(context, popup.url); home.dismissPopup() }) {
                    Text(stringResource(R.string.popup_open_link))
                } else TextButton(home::dismissPopup) { Text(stringResource(R.string.popup_ok)) }
            },
            dismissButton = if (hasLink) { { TextButton(home::dismissPopup) { Text(stringResource(R.string.popup_ok)) } } } else null
        )
    }
    if (searching) {
        LaunchedEffect(query) {
            kotlinx.coroutines.delay(1200)
            if (query.trim().length > 1) home.rememberQuery(query.trim())
        }
    }
    BackHandler(selected != null || searching || tab != Tab.Home) {
        when {
            selected != null -> home.select(null)
            searching -> navigate(tab)
            else -> navigate(Tab.Home)
        }
    }
    if (selected != null) {
        key(selected.libraryKey) { DetailsScreen(home, selected) { home.select(null) } }
        return
    }
    Scaffold(
        bottomBar = {
            if (!searching) NavigationBar(containerColor = Color(0xFF191724), tonalElevation = 0.dp) {
                Tab.entries.forEach { item ->
                    NavigationBarItem(
                        selected = tab == item, onClick = { navigate(item) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedTextColor = Lilac, selectedIconColor = Lilac,
                            unselectedTextColor = Muted, unselectedIconColor = Muted
                        ),
                        icon = {
                            when (item) {
                                Tab.Home -> Icon(Icons.Default.Home, null)
                                Tab.Movies -> Icon(painterResource(R.drawable.ic_film), null)
                                Tab.Anime -> Icon(Icons.Default.Star, null)
                                Tab.Series -> Icon(painterResource(R.drawable.ic_tv), null)
                                Tab.Saved -> Icon(Icons.Default.Favorite, null)
                                Tab.Downloads -> Icon(painterResource(R.drawable.ic_download), null)
                            }
                        },
                        label = { Text(item.label, fontSize = 11.sp, maxLines = 1) }
                    )
                }
            }
        }
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            if (searching) {
                val focus = remember { FocusRequester() }
                OutlinedTextField(
                    value = query, onValueChange = { query = it }, singleLine = true,
                    modifier = Modifier.fillMaxWidth().padding(16.dp).focusRequester(focus),
                    shape = CircleShape,
                    placeholder = { Text("جستجوی فیلم یا سریال") },
                    leadingIcon = { Icon(Icons.Default.Search, null) },
                    trailingIcon = {
                        IconButton({ navigate(tab) }) { Icon(Icons.Default.Close, "بستن جستجو") }
                    }
                )
                LaunchedEffect(Unit) { focus.requestFocus() }
            } else {
                Row(Modifier.fillMaxWidth().height(64.dp).padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (tab == Tab.Home) {
                        Image(painterResource(R.drawable.mylib), null, Modifier.size(38.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineSmall)
                    } else {
                        Text(tab.label, Modifier.padding(start = 4.dp), style = MaterialTheme.typography.titleLarge)
                    }
                    Spacer(Modifier.weight(1f))
                    if (tab != Tab.Downloads) {
                        IconButton(onClick = home::refresh, enabled = !home.loading) { Icon(Icons.Default.Refresh, "به‌روزرسانی", tint = Muted) }
                        FilledTonalIconButton(onClick = { searching = true }) { Icon(Icons.Default.Search, "جستجو") }
                    }
                }
            }
            if (tab == Tab.Downloads && !searching) {
                DownloadsScreen()
                return@Column
            }
            if (home.loading) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp))
            if (home.failed) {
                val message = when {
                    home.catalog == null -> R.string.catalog_unavailable
                    home.bundled -> R.string.catalog_offline
                    else -> R.string.catalog_stale
                }
                CatalogError(stringResource(message), home::refresh)
            }
            val catalog = home.catalog
            if (catalog == null) {
                if (home.loading) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            } else screenState.SaveableStateProvider(if (searching) "search" else tab.name) {
                if (tab == Tab.Home && !searching) Discover(catalog, home, ::navigate)
                else Browse(catalog, home, tab, if (searching) query else null) { query = it }
            }
        }
    }
}

@Composable
internal fun CatalogError(message: String, onRetry: () -> Unit) {
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
        shape = MaterialTheme.shapes.medium, color = Panel
    ) {
        Row(Modifier.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(message, style = MaterialTheme.typography.bodySmall, color = Muted)
                Text(stringResource(R.string.catalog_vpn_hint), style = MaterialTheme.typography.bodyMedium)
            }
            TextButton(onClick = onRetry) { Text(stringResource(R.string.retry)) }
        }
    }
}

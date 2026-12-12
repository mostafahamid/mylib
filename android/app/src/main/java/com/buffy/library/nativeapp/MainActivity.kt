package com.buffy.library.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalLayoutDirection

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(background = Color(0xFF09111A))) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                    Home()
                }
            }
        }
    }
}

@Composable
private fun Home() {
    var showSeries by rememberSaveable { mutableStateOf(false) }
    Scaffold { insets ->
        Column(
            modifier = Modifier.padding(insets).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                FilterChip(
                    selected = !showSeries,
                    onClick = { showSeries = false },
                    label = { Text(stringResource(R.string.movies)) },
                )
                FilterChip(
                    selected = showSeries,
                    onClick = { showSeries = true },
                    label = { Text(stringResource(R.string.series)) },
                )
            }
            Card(Modifier.fillMaxWidth()) {
                Text(
                    text = stringResource(if (showSeries) R.string.no_series else R.string.no_movies),
                    modifier = Modifier.padding(24.dp),
                )
            }
        }
    }
}

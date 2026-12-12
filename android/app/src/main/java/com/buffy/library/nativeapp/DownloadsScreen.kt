package com.buffy.library.nativeapp

import android.Manifest
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DownloadSheet(target: DownloadTarget, dismiss: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    fun enqueue() {
        if (busy) return
        busy = true
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching { context.getSystemService(DownloadManager::class.java).enqueueFile(target) }
            }
            busy = false
            if (result.getOrDefault(-1) > 0) {
                context.toast("به صف دانلود اضافه شد")
                dismiss()
            } else context.toast("ثبت دانلود ممکن نشد. مدیر دیگری را انتخاب کنید.")
        }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) enqueue() else context.toast("ذخیره در پوشهٔ دانلود مجوز می‌خواهد")
    }
    val source = target.source
    ModalBottomSheet(onDismissRequest = dismiss, containerColor = Panel,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp)
            .padding(bottom = 20.dp)) {
            Text("انتخاب مدیر دانلود", style = MaterialTheme.typography.titleLarge)
            Text(target.displayName, color = Muted, style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.padding(vertical = 8.dp))
            Row(Modifier.fillMaxWidth().background(Night, RoundedCornerShape(14.dp)).padding(start = 12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f).padding(vertical = 8.dp)) {
                    SelectionContainer {
                        Text(source.url, style = MaterialTheme.typography.bodySmall.copy(textDirection = TextDirection.Ltr),
                            maxLines = 2, overflow = TextOverflow.Ellipsis, color = Muted)
                    }
                }
                IconButton({ context.copyLink(source) }, Modifier.size(48.dp)) {
                    Icon(painterResource(R.drawable.ic_copy), "کپی لینک دانلود", tint = Lilac)
                }
            }
            Spacer(Modifier.height(8.dp))
            if (!source.isStream) {
                Button(
                    onClick = {
                        val write = Manifest.permission.WRITE_EXTERNAL_STORAGE
                        if (Build.VERSION.SDK_INT <= 28 && context.checkSelfPermission(write) != PackageManager.PERMISSION_GRANTED) {
                            permission.launch(write)
                        } else enqueue()
                    },
                    enabled = !busy, modifier = Modifier.fillMaxWidth().height(50.dp).testTag("native-download")
                ) {
                    Icon(painterResource(R.drawable.ic_download), null, Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("دانلود با اندروید")
                }
            } else Text("این لینک فهرست پخش است. از برنامهٔ سازگار با استریم استفاده کنید.", color = Muted)
            ExternalManager.entries.forEach { manager ->
                ListItem(
                    headlineContent = { Text(manager.label, style = MaterialTheme.typography.titleMedium) },
                    leadingContent = { Icon(painterResource(R.drawable.ic_download), null, tint = Lilac) },
                    trailingContent = { Icon(Icons.Default.KeyboardArrowLeft, null) },
                    colors = ListItemDefaults.colors(containerColor = Panel),
                    modifier = Modifier.clickable { if (context.openLink(source, manager)) dismiss() }
                )
            }
            OutlinedButton(
                onClick = { if (context.openLink(source)) dismiss() },
                modifier = Modifier.fillMaxWidth()
            ) {
                Icon(Icons.Default.Share, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("سایر برنامه‌ها و مرورگر")
            }
        }
    }
}

@Composable
internal fun DownloadsScreen() {
    val context = LocalContext.current
    val manager = remember { context.getSystemService(DownloadManager::class.java) }
    var transfers by remember { mutableStateOf<List<Transfer>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var cancel by remember { mutableStateOf<Transfer?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(refresh) {
        do {
            val result = withContext(Dispatchers.IO) { runCatching { manager.transfers() } }
            transfers = result.getOrNull()
            failed = result.isFailure
            if (transfers?.any { it.active } != true) break
            delay(1500)
        } while (isActive)
    }
    val list = transfers
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text("دانلودهای اندروید در پوشهٔ Downloads ذخیره می‌شوند. دانلودهای سایر برنامه‌ها را در همان برنامه پیگیری کنید.",
                color = Muted, style = MaterialTheme.typography.bodyMedium)
        }
        when {
            failed -> item { TextButton({ refresh++ }) { Text("تلاش دوباره برای دریافت فهرست") } }
            list == null -> item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            list.isEmpty() -> item {
                Column(Modifier.fillMaxWidth().padding(top = 80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(painterResource(R.drawable.ic_download), null, tint = Lilac,
                        modifier = Modifier.background(Panel, CircleShape).padding(20.dp).size(36.dp))
                    Spacer(Modifier.height(16.dp))
                    Text("هنوز دانلودی در این فهرست ندارید")
                }
            }
            else -> items(list, key = { it.id }) { row ->
                Column(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(16.dp)).padding(14.dp)) {
                    Text(row.title, style = MaterialTheme.typography.titleSmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    if (row.active) {
                        Spacer(Modifier.height(12.dp))
                        if (row.total > 0) LinearProgressIndicator(
                            progress = { (row.bytes.toFloat() / row.total).coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth()
                        ) else LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(row.statusText, color = if (row.failed) MaterialTheme.colorScheme.error else Lilac)
                            val size = Formatter.formatShortFileSize(context, row.bytes)
                            val total = if (row.active && row.total > 0) " / " + Formatter.formatShortFileSize(context, row.total) else ""
                            Text(size + total, style = MaterialTheme.typography.bodySmall, color = Muted)
                        }
                        if (row.done) TextButton({ context.viewDownload(manager, row.id) }) { Text("باز کردن") }
                        else IconButton({ cancel = row }) {
                            Icon(Icons.Default.Close, if (row.active) "لغو دانلود" else "حذف از فهرست")
                        }
                    }
                }
            }
        }
    }
    cancel?.let { row ->
        AlertDialog(
            onDismissRequest = { cancel = null },
            title = { Text(if (row.active) "دانلود لغو شود؟" else "از فهرست حذف شود؟") },
            text = { Text(row.title) },
            confirmButton = {
                TextButton(onClick = {
                    cancel = null
                    scope.launch {
                        val result = withContext(Dispatchers.IO) {
                            runCatching {
                                // A transfer can finish while the confirmation is open.
                                if (manager.transfers().any { it.id == row.id && !it.done }) manager.remove(row.id)
                            }
                        }
                        if (result.isFailure) context.toast("امکان لغو دانلود وجود ندارد")
                        refresh++
                    }
                }) { Text("تأیید") }
            },
            dismissButton = { TextButton({ cancel = null }) { Text("بازگشت") } }
        )
    }
}

private fun Context.viewDownload(manager: DownloadManager, id: Long) {
    runCatching {
        val uri = requireNotNull(manager.getUriForDownloadedFile(id))
        startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, manager.getMimeTypeForDownloadedFile(id))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    }.onFailure { toast("فایل را از پوشهٔ دانلودها باز کنید") }
}

package com.buffy.library.nativeapp

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

@UnstableApi
class VideoPlayerActivity : ComponentActivity() {
    companion object {
        fun intent(context: Context, title: String, episode: Episode, selected: Int) =
            Intent(context, VideoPlayerActivity::class.java).apply {
                putExtra("title", title)
                putExtra("episode", episode.label)
                putExtra("key", "$title · ${episode.label}")
                putExtra("urls", episode.sources.map { it.url }.toTypedArray())
                putExtra("labels", episode.sources.map { it.label }.toTypedArray())
                putExtra("source", selected)
            }
    }

    private lateinit var urls: Array<String>
    private lateinit var labels: Array<String>
    private lateinit var episodeLabel: String
    private val titleName by lazy { intent.getStringExtra("title").orEmpty() }
    private val trailer by lazy { intent.getBooleanExtra("trailer", false) }
    private fun resumeAt(): Long = if (trailer) 0L else history.getLong(key, 0)
    private val key get() = "$titleName · $episodeLabel"
    private val queue by lazy {
        val raw = if (intent.getBooleanExtra("seriesQueue", false))
            getSharedPreferences("queue", MODE_PRIVATE).getString("next", "[]") else "[]"
        com.google.gson.Gson().fromJson(raw, Array<Episode>::class.java).toList()
    }
    private var queueIndex = -1
    private var locked = false
    private val attempted = mutableSetOf<Int>()
    private lateinit var nextPanel: Button
    private lateinit var tools: HorizontalScrollView
    private lateinit var lock: Button
    private lateinit var heading: TextView
    private var countdown: android.os.CountDownTimer? = null
    private var delayMs = 0L
    private var cueGeneration = 0
    private var speed = 1f
    private var pendingPosition: Long? = null
    private fun setEpisode(index: Int) {
        queueIndex = index
        if (index < 0) {
            episodeLabel = intent.getStringExtra("episode").orEmpty()
            urls = requireNotNull(intent.getStringArrayExtra("urls"))
            labels = requireNotNull(intent.getStringArrayExtra("labels"))
        } else {
            val ep = queue[index]
            episodeLabel = ep.label
            urls = ep.sources.map { it.url }.toTypedArray()
            labels = ep.sources.map { it.label }.toTypedArray()
        }
        attempted.clear()
    }
    private val history by lazy { getSharedPreferences("history", MODE_PRIVATE) }
    private lateinit var screen: PlayerView
    private lateinit var errorPanel: LinearLayout
    private lateinit var errorText: TextView
    private lateinit var errorHint: TextView
    private var selected = 0
    private var resume = true
    internal var player: ExoPlayer? = null
        private set

    private val checkpoint = object : Runnable {
        override fun run() {
            savePosition()
            screen.postDelayed(this, 5000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        pendingPosition = savedInstanceState?.getLong("position")
        setEpisode(savedInstanceState?.getInt("cursor") ?: -1)
        speed = savedInstanceState?.getFloat("speed") ?: 1f
        selected = savedInstanceState?.getInt("source") ?: intent.getIntExtra("source", 0)
        resume = savedInstanceState?.getBoolean("resume") ?: true
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        screen = PlayerView(this).apply {
            setBackgroundColor(Color.BLACK)
            setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
            setShowNextButton(false)
            setShowPreviousButton(false)
            setShowFastForwardButton(true)
            setShowRewindButton(true)
        }
        val root = FrameLayout(this)
        root.addView(screen)
        val bar = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setBackgroundColor(0x99000000.toInt())
            addView(button("بازگشت") { finish() })
            addView(button("کیفیت") { selectTrack(C.TRACK_TYPE_VIDEO, "کیفیت") })
            addView(button("صدا") { selectTrack(C.TRACK_TYPE_AUDIO, "صدا") })
            addView(button("زیرنویس") { selectTrack(C.TRACK_TYPE_TEXT, "زیرنویس") })
            addView(button("سرعت") {
                val speeds = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)
                AlertDialog.Builder(this@VideoPlayerActivity).setTitle("سرعت پخش")
                    .setItems(speeds.map { "$it×" }.toTypedArray()) { _, i ->
                        speed = speeds[i]
                        player?.setPlaybackSpeed(speed)
                    }.show()
            })
            addView(button("ظاهر زیرنویس") { styleCaptions() })
            if (android.os.Build.VERSION.SDK_INT >= 26 && packageManager.hasSystemFeature("android.software.picture_in_picture")) {
                addView(button("پنجره") {
                    runCatching { enterPictureInPictureMode(android.app.PictureInPictureParams.Builder().build()) }
                })
            }
            val intro = intent.getIntExtra("introEnd", 0)
            if (intro > 0) addView(button("رد کردن تیتراژ") {
                player?.let { if (it.currentPosition < intro * 1000L) it.seekTo(intro * 1000L) }
            })
            addView(button("قفل") { setLocked(true) })
            if (queue.isNotEmpty()) addView(button("بعدی") { advance() })
            heading = TextView(context).apply {
                text = key
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                setTextColor(Color.WHITE)
            }
            addView(heading)
        }
        tools = HorizontalScrollView(this).apply {
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            addView(bar)
        }
        root.addView(tools, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))
        lock = button("باز کردن قفل") { setLocked(false) }.apply { visibility = View.GONE }
        root.addView(lock, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END))
        screen.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener {
            tools.visibility = if (locked || isInPictureInPictureMode) View.GONE else it
        })
        nextPanel = button("") { cancelNext() }.apply { visibility = View.GONE }
        root.addView(nextPanel, FrameLayout.LayoutParams(-2, -2, Gravity.CENTER))
        errorText = TextView(this).apply {
            gravity = Gravity.CENTER
            setTextColor(Color.LTGRAY)
        }
        errorPanel = LinearLayout(this).apply {
            visibility = View.GONE
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(0xDD151B28.toInt())
            setPadding(32, 16, 32, 16)
            addView(errorText)
            errorHint = TextView(context).apply {
                setText(R.string.playback_vpn_hint)
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                textSize = 16f
            }
            addView(errorHint)
            addView(button(getString(R.string.retry)) {
                if (trailer) {
                    attempted.clear()
                    selected = 0
                }
                load(resumeAt(), true)
            })
            if (urls.size > 1) addView(button("نسخهٔ دیگر") { selectTrack(C.TRACK_TYPE_VIDEO, "نسخهٔ دیگر") })
        }
        root.addView(errorPanel, FrameLayout.LayoutParams(-2, -2, Gravity.CENTER))
        setContentView(root)
    }

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        setOnClickListener { action() }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) WindowCompat.getInsetsController(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun onStart() {
        super.onStart()
        val exo = ExoPlayer.Builder(this)
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .setAudioAttributes(AudioAttributes.DEFAULT, true)
            .setHandleAudioBecomingNoisy(true)
            .build()
        player = exo
        exo.setPlaybackSpeed(speed)
        screen.player = exo
        exo.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                val failedAt = exo.currentPosition
                val failedDuration = exo.duration.takeIf { it > 0 } ?: 0L
                val failedNearEnd = !trailer && ResumePolicy.isFinished(failedAt, failedDuration)
                if (!trailer && failedAt > 0 && !exo.isCurrentMediaItemLive && !failedNearEnd) {
                    persistPosition(failedAt, failedDuration)
                }
                val backup = urls.indices.filter { it !in attempted }
                    .maxByOrNull { labels[it].contains("دوبله") == labels[selected].contains("دوبله") }
                if (backup != null && !exo.isCurrentMediaItemLive) {
                    selected = backup
                    toast("تلاش با نسخهٔ دیگر · " + labels[backup])
                    // Near the credits a cleared history key would otherwise restart the backup from zero.
                    load(if (failedNearEnd) failedAt else resumeAt(), true)
                    return
                }
                if (failedNearEnd) persistPosition(failedAt, failedDuration)
                val cause = error.cause
                val networkFailure = playbackFailureKind(error.errorCode, cause) == PlaybackFailureKind.NETWORK
                errorText.text = when {
                    cause is HttpDataSource.InvalidResponseCodeException ->
                        getString(R.string.http_error, cause.responseCode)
                    networkFailure -> getString(R.string.playback_network_error)
                    else -> getString(R.string.playback_error, error.errorCodeName)
                }
                errorHint.setText(if (networkFailure) R.string.playback_network_hint else R.string.playback_vpn_hint)
                errorPanel.visibility = View.VISIBLE
                screen.showController()
            }
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) {
                    if (trailer) return
                    history.edit().remove(key).putBoolean("seen:$key", true)
                        .remove("time:$titleName").remove("last:$titleName").apply()
                    if (queueIndex + 1 < queue.size) startCountdown()
                } else cancelNext()
            }

            override fun onCues(cueGroup: androidx.media3.common.text.CueGroup) {
                if (delayMs <= 0) return
                val generation = cueGeneration
                screen.subtitleView?.setCues(emptyList())
                screen.postDelayed({
                    if (generation == cueGeneration) screen.subtitleView?.setCues(cueGroup.cues)
                }, delayMs)
            }
        })
        load(pendingPosition ?: resumeAt(), resume)
        pendingPosition = null
        screen.postDelayed(checkpoint, 5000)
    }

    private fun load(position: Long, play: Boolean) {
        cancelNext()
        cueGeneration++
        errorPanel.visibility = View.GONE
        attempted.add(selected)
        player?.apply {
            trackSelectionParameters = trackSelectionParameters.buildUpon().clearOverrides().build()
            val uri = urls[selected]
            val item = MediaItem.Builder().setUri(uri)
            if (trailer && !uri.substringBefore('?').endsWith(".m3u8", ignoreCase = true) &&
                uri.contains("/api/teaser?")) item.setMimeType(MimeTypes.VIDEO_MP4)
            setMediaItem(item.build(), position)
            prepare()
            playWhenReady = play
        }
    }

    private fun selectTrack(type: Int, title: String) {
        val exo = player ?: return
        val choices = mutableListOf<Pair<String, () -> Unit>>()
        if (type == C.TRACK_TYPE_VIDEO && urls.size > 1) {
            labels.forEachIndexed { index, label ->
                choices.add((if (index == selected) "✓ $label" else label) to {
                    val failed = exo.playerError != null
                    val position = if (failed) history.getLong(key, 0) else exo.currentPosition
                    selected = index
                    load(position, failed || exo.playWhenReady)
                })
            }
        }
        fun pick(override: TrackSelectionOverride?, disable: Boolean = false) {
            val builder = exo.trackSelectionParameters.buildUpon()
                .clearOverridesOfType(type)
                .setTrackTypeDisabled(type, disable)
            if (override != null) builder.setOverrideForType(override)
            exo.trackSelectionParameters = builder.build()
        }
        val tracks = exo.currentTracks.groups.filter { it.type == type }
        if (tracks.isNotEmpty()) {
            choices.add("خودکار" to { pick(null) })
            if (type == C.TRACK_TYPE_TEXT) choices.add("خاموش" to { pick(null, true) })
        }
        for (group in tracks) {
            for (i in 0 until group.length) {
                if (!group.isTrackSupported(i)) continue
                val format = group.getTrackFormat(i)
                val label = listOfNotNull(
                    format.label, format.language,
                    format.height.takeIf { it > 0 }?.let { "${it}p" },
                    format.bitrate.takeIf { it > 0 }?.let { "${it / 1000} kbps" }
                ).joinToString(" · ").ifBlank { "$title ${choices.size}" }
                choices.add((if (group.isTrackSelected(i)) "✓ $label" else label) to {
                    pick(TrackSelectionOverride(group.mediaTrackGroup, i))
                })
            }
        }
        if (choices.isEmpty()) {
            Toast.makeText(this, "ترک قابل انتخابی وجود ندارد", Toast.LENGTH_SHORT).show()
            return
        }
        AlertDialog.Builder(this).setTitle(title)
            .setItems(choices.map { it.first }.toTypedArray()) { _, which -> choices[which].second() }
            .show()
    }

    private fun setLocked(value: Boolean) {
        locked = value
        screen.useController = !value
        lock.visibility = if (value) View.VISIBLE else View.GONE
        if (value) tools.visibility = View.GONE else screen.showController()
    }

    override fun onPictureInPictureModeChanged(active: Boolean, config: android.content.res.Configuration) {
        super.onPictureInPictureModeChanged(active, config)
        screen.useController = !active && !locked
        if (active) tools.visibility = View.GONE
        lock.visibility = if (!active && locked) View.VISIBLE else View.GONE
    }

    private fun cancelNext() {
        countdown?.cancel()
        countdown = null
        nextPanel.visibility = View.GONE
    }

    private fun startCountdown() {
        cancelNext()
        setLocked(false)
        nextPanel.visibility = View.VISIBLE
        countdown = object : android.os.CountDownTimer(6000, 1000) {
            override fun onTick(left: Long) {
                nextPanel.text = "قسمت بعدی تا " + ((left + 999) / 1000) + " ثانیه · لغو"
            }
            override fun onFinish() { advance() }
        }.start()
    }

    private fun advance() {
        if (queueIndex + 1 >= queue.size) {
            toast("آخرین قسمت موجود")
            return
        }
        val preferred = labels[selected]
        savePosition()
        setEpisode(queueIndex + 1)
        selected = labels.indexOf(preferred).coerceAtLeast(0)
        heading.text = key
        load(resumeAt(), true)
    }

    private fun styleCaptions() {
        val captions = screen.subtitleView ?: return
        val options = arrayOf("سفید", "زرد", "کوچک", "متوسط", "بزرگ", "بدون تأخیر", "نیم ثانیه تأخیر", "یک ثانیه تأخیر", "دو ثانیه تأخیر")
        AlertDialog.Builder(this).setTitle("زیرنویس قابل انتخاب").setItems(options) { _, i ->
            captions.setApplyEmbeddedStyles(false)
            when (i) {
                0, 1 -> captions.setStyle(androidx.media3.ui.CaptionStyleCompat(
                    if (i == 0) Color.WHITE else Color.YELLOW, 0x88000000.toInt(), Color.TRANSPARENT,
                    androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_OUTLINE, Color.BLACK, null))
                in 2..4 -> captions.setFractionalTextSize(listOf(0.04f, 0.055f, 0.075f)[i - 2])
                else -> {
                    cueGeneration++
                    delayMs = listOf(0L, 500L, 1000L, 2000L)[i - 5]
                }
            }
        }.show()
    }

    private fun persistPosition(position: Long, duration: Long) {
        if (trailer) return
        when {
            ResumePolicy.isFinished(position, duration) -> {
                // Do not offer the credits as the saved position; treat the episode as watched.
                history.edit().remove(key).putBoolean("seen:$key", true)
                    .remove("time:$titleName").remove("last:$titleName").apply()
            }
            ResumePolicy.shouldSave(position, duration) -> {
                history.edit().putLong(key, position).putString("last:$titleName", episodeLabel)
                    .putLong("time:$titleName", System.currentTimeMillis()).apply()
            }
        }
    }

    private fun savePosition() {
        if (trailer) return
        val exo = player ?: return
        if (exo.playbackState in listOf(Player.STATE_READY, Player.STATE_BUFFERING) && !exo.isCurrentMediaItemLive) {
            persistPosition(exo.currentPosition, exo.duration.takeIf { it > 0 } ?: 0L)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        // A seek can put the player back into BUFFERING immediately before recreation.
        val current = player
        val position = when {
            current == null || current.playerError != null -> history.getLong(key, 0)
            current.isCurrentMediaItemLive || current.playbackState == Player.STATE_ENDED -> 0L
            else -> current.currentPosition
        }
        outState.putLong("position", position)
        outState.putInt("cursor", queueIndex)
        outState.putFloat("speed", speed)
        outState.putInt("source", selected)
        outState.putBoolean("resume", player?.playWhenReady ?: resume)
        super.onSaveInstanceState(outState)
    }

    override fun onStop() {
        cancelNext()
        cueGeneration++
        screen.removeCallbacks(checkpoint)
        savePosition()
        if (trailer) pendingPosition = player?.currentPosition
        resume = player?.playWhenReady ?: resume
        screen.player = null
        player?.release()
        player = null
        super.onStop()
    }
}

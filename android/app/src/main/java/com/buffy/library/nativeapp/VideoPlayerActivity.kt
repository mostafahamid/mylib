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
                putExtra("key", "$title · ${episode.label}")
                putExtra("urls", episode.sources.map { it.url }.toTypedArray())
                putExtra("labels", episode.sources.map { it.label }.toTypedArray())
                putExtra("source", selected)
            }
    }

    private val urls by lazy { requireNotNull(intent.getStringArrayExtra("urls")) }
    private val labels by lazy { requireNotNull(intent.getStringArrayExtra("labels")) }
    private val key by lazy { requireNotNull(intent.getStringExtra("key")) }
    private val history by lazy { getSharedPreferences("history", MODE_PRIVATE) }
    private lateinit var screen: PlayerView
    private lateinit var errorPanel: LinearLayout
    private lateinit var errorText: TextView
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
            addView(TextView(context).apply {
                text = key
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                setTextColor(Color.WHITE)
            })
        }
        root.addView(bar, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))
        screen.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { bar.visibility = it })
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
            addView(TextView(context).apply {
                setText(R.string.playback_vpn_hint)
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                textSize = 16f
            })
            addView(button(getString(R.string.retry)) { load(history.getLong(key, 0), true) })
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
        screen.player = exo
        exo.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                if (exo.currentPosition > 0 && !exo.isCurrentMediaItemLive) {
                    history.edit().putLong(key, exo.currentPosition).apply()
                }
                val cause = error.cause
                errorText.text = when (cause) {
                    is HttpDataSource.InvalidResponseCodeException ->
                        getString(R.string.http_error, cause.responseCode)
                    else -> getString(R.string.playback_error, error.errorCodeName)
                }
                errorPanel.visibility = View.VISIBLE
                screen.showController()
            }
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_ENDED) history.edit().remove(key).apply()
            }
        })
        load(history.getLong(key, 0), resume)
        screen.postDelayed(checkpoint, 5000)
    }

    private fun load(position: Long, play: Boolean) {
        errorPanel.visibility = View.GONE
        player?.apply {
            trackSelectionParameters = trackSelectionParameters.buildUpon().clearOverrides().build()
            setMediaItem(MediaItem.fromUri(urls[selected]), position)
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

    private fun savePosition() {
        val exo = player ?: return
        if (exo.playbackState == Player.STATE_READY && !exo.isCurrentMediaItemLive) {
            history.edit().putLong(key, exo.currentPosition).apply()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt("source", selected)
        outState.putBoolean("resume", player?.playWhenReady ?: resume)
        super.onSaveInstanceState(outState)
    }

    override fun onStop() {
        screen.removeCallbacks(checkpoint)
        savePosition()
        resume = player?.playWhenReady ?: resume
        screen.player = null
        player?.release()
        player = null
        super.onStop()
    }
}

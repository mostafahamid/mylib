package com.buffy.library;

import android.app.Activity;
import android.content.Intent;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.MediaController;
import android.widget.Toast;
import android.widget.VideoView;

public class PlayerActivity extends Activity {

    private VideoView vv;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN
                | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        vv = new VideoView(this);
        vv.setLayoutParams(new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        android.widget.FrameLayout fl = new android.widget.FrameLayout(this);
        fl.setLayoutParams(new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        fl.addView(vv);
        setContentView(fl);

        hideSystemUi();

        String url = getIntent().getStringExtra("url");
        if (url == null || url.trim().isEmpty()) { finish(); return; }
        final String cleanUrl = url.trim();
        String sub = getIntent().getStringExtra("sub");
        final String subUrl = (sub == null || sub.trim().isEmpty()) ? null : sub.trim();

        // The built-in MediaPlayer cannot read Matroska (MKV), and it has no
        // subtitle tracks. Send those files straight to VLC or mpv-android.
        if ((needsExternalPlayer(cleanUrl) || subUrl != null) && openExternal(cleanUrl, subUrl)) {
            finish();
            return;
        }

        MediaController mc = new MediaController(this);
        mc.setAnchorView(vv);
        vv.setMediaController(mc);
        vv.setVideoURI(Uri.parse(cleanUrl));
        vv.setOnPreparedListener(new android.media.MediaPlayer.OnPreparedListener() {
            public void onPrepared(android.media.MediaPlayer mp) { vv.start(); }
        });
        vv.setOnErrorListener(new MediaPlayer.OnErrorListener() {
            @Override
            public boolean onError(MediaPlayer mp, int what, int extra) {
                try {
                    String mime = cleanUrl.toLowerCase().contains(".mkv") ? "video/x-matroska" : "video/*";
                    Intent ext = new Intent(Intent.ACTION_VIEW);
                    ext.setDataAndType(Uri.parse(cleanUrl), mime);
                    ext.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (getPackageManager().resolveActivity(ext, 0) != null) {
                        startActivity(ext);
                        finish();
                        return true;
                    }
                } catch (Exception ignored) {
                }

                Toast.makeText(PlayerActivity.this,
                        "پخش در پلیر داخلی ممکن نشد. VLC یا پلیر بیرونی نصب کنید.",
                        Toast.LENGTH_LONG).show();
                finish();
                return true;
            }
        });
    }

    private boolean needsExternalPlayer(String url) {
        String l = url.toLowerCase();
        return l.contains(".mkv") || l.contains(".avi") || l.contains(".flv") || l.contains(".wmv");
    }

    private boolean openExternal(String url, String subUrl) {
        String mime = url.toLowerCase().contains(".mkv") ? "video/x-matroska" : "video/*";
        Uri uri = Uri.parse(url);

        // mpv-android first: libmpv handles MKV and external subtitles well.
        if (subUrl != null) {
            try {
                Intent mpv = new Intent(Intent.ACTION_VIEW);
                mpv.setPackage("is.xyz.mpv");
                mpv.setDataAndType(uri, "video/any");
                mpv.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                Uri[] subs = new Uri[]{ Uri.parse(subUrl) };
                mpv.putExtra("subs", subs);
                mpv.putExtra("subs.enable", subs);
                if (getPackageManager().resolveActivity(mpv, 0) != null) {
                    startActivity(mpv);
                    return true;
                }
            } catch (Exception ignored) {
            }
        }

        // VLC: it plays MKV and reads the embedded subtitle tracks.
        try {
            Intent vlc = new Intent(Intent.ACTION_VIEW);
            vlc.setPackage("org.videolan.vlc");
            vlc.setDataAndType(uri, mime);
            vlc.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (subUrl != null) vlc.putExtra("subtitles_location", subUrl);
            startActivity(vlc);
            return true;
        } catch (Exception ignored) {
        }

        // Any other video player that accepts the file.
        try {
            Intent any = new Intent(Intent.ACTION_VIEW);
            any.setDataAndType(uri, mime);
            any.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (subUrl != null) any.putExtra("subs", new Uri[]{ Uri.parse(subUrl) });
            if (getPackageManager().resolveActivity(any, 0) != null) {
                startActivity(any);
                return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (vv != null && vv.isPlaying()) {
            vv.pause();
        }
    }

    @Override
    protected void onDestroy() {
        if (vv != null) {
            try { vv.stopPlayback(); } catch (Exception ignored) {}
        }
        super.onDestroy();
    }

    private void hideSystemUi() {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            getWindow().getInsetsController().hide(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }
}

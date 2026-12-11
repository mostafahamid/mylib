package com.buffy.library;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

public class MainActivity extends Activity {

    private static final String SITE_URL = "https://mylib-site.pages.dev/app.html";
    private static final String SITE_HOST = "mylib-site.pages.dev";

    private WebView web;
    private WebChromeClient chromeClient;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private int originalOrientation;
    private boolean playerFullscreen = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0B0D10);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setLoadWithOverviewMode(false);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(false);

        chromeClient = new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    onHideCustomView();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                originalOrientation = getRequestedOrientation();
                FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                decor.addView(customView, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                hideSystemUi();
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                decor.removeView(customView);
                customView = null;
                if (customViewCallback != null) customViewCallback.onCustomViewHidden();
                customViewCallback = null;
                setRequestedOrientation(originalOrientation);
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                showSystemUi();
            }
        };

        web.setWebChromeClient(chromeClient);

        web.addJavascriptInterface(new JsBridge(), "Android");
        // Load the live site so new movies/series appear without reinstalling.
        // Fall back to bundled assets if there is no network.
        web.setWebViewClient(new WebViewClient() {
            private boolean fallback = false;
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null || url.trim().isEmpty()) return true;
                if (url.startsWith("file://")) return false;

                Uri u = Uri.parse(url);
                String host = u.getHost();
                if (host != null && (host.equals(SITE_HOST) || host.endsWith(".pages.dev") || host.endsWith("mylib-site.pages.dev"))) {
                    return false;
                }

                if (url.startsWith("vlc://")) {
                    String target = url.substring("vlc://".length());
                    openExternalOrInternalPlayer(target);
                    return true;
                }

                if (url.startsWith("intent:")) {
                    try {
                        Intent intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        if (getPackageManager().resolveActivity(intent, 0) != null) {
                            startActivity(intent);
                        } else {
                            Uri data = intent.getData();
                            if (data != null) {
                                openExternalOrInternalPlayer(data.toString());
                            }
                        }
                    } catch (Exception ignored) {
                    }
                    return true;
                }

                // other external urls -> let the system handle (browser/download manager)
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (!fallback && failingUrl != null && failingUrl.startsWith(SITE_URL)) {
                    fallback = true;
                    view.loadUrl("file:///android_asset/index.html");
                }
            }
        });

        web.loadUrl(SITE_URL);
        setContentView(web);
    }

    private String mimeFor(String url) {
        String l = (url == null ? "" : url).toLowerCase();
        if (l.contains(".mkv")) return "video/x-matroska";
        if (l.contains(".mp4")) return "video/mp4";
        if (l.contains(".webm")) return "video/webm";
        if (l.contains(".m4v")) return "video/x-m4v";
        if (l.contains(".mov")) return "video/quicktime";
        if (l.contains(".ts")) return "video/mp2ts";
        if (l.contains(".m3u8")) return "application/x-mpegURL";
        return "video/*";
    }

    public void openExternalOrInternalPlayer(String targetUrl) {
        openExternalOrInternalPlayer(targetUrl, null);
    }

    public void openExternalOrInternalPlayer(String targetUrl, String subtitleUrl) {
        if (targetUrl == null || targetUrl.trim().isEmpty()) return;
        final String clean = targetUrl.trim();
        final String mime = mimeFor(clean);
        final Uri uri = Uri.parse(clean);
        final String sub = (subtitleUrl == null || subtitleUrl.trim().isEmpty()) ? null : subtitleUrl.trim();

        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                // 1) try VLC directly with the exact MIME; it reads "subtitles_location"
                try {
                    Intent vlc = new Intent(Intent.ACTION_VIEW);
                    vlc.setPackage("org.videolan.vlc");
                    vlc.setDataAndType(uri, mime);
                    vlc.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (sub != null) vlc.putExtra("subtitles_location", sub);
                    startActivity(vlc);
                    return;
                } catch (ActivityNotFoundException ignored) {
                } catch (Exception ignored) {
                }

                // 1b) mpv-android: it reads the "subs" array of subtitle URIs
                try {
                    Intent mpv = new Intent(Intent.ACTION_VIEW);
                    mpv.setPackage("is.xyz.mpv");
                    mpv.setDataAndType(uri, "video/any");
                    mpv.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (sub != null) {
                        Uri[] subs = new Uri[]{ Uri.parse(sub) };
                        mpv.putExtra("subs", subs);
                        mpv.putExtra("subs.enable", subs);
                    }
                    if (getPackageManager().resolveActivity(mpv, 0) != null) {
                        startActivity(mpv);
                        return;
                    }
                } catch (Exception ignored) {
                }

                // 2) try any other installed video player
                try {
                    Intent any = new Intent(Intent.ACTION_VIEW);
                    any.setDataAndType(uri, mime);
                    any.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (getPackageManager().resolveActivity(any, 0) != null) {
                        startActivity(any);
                        return;
                    }
                } catch (Exception ignored) {
                }

                // 3) fallback with video/*
                try {
                    Intent wild = new Intent(Intent.ACTION_VIEW);
                    wild.setDataAndType(uri, "video/*");
                    wild.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (getPackageManager().resolveActivity(wild, 0) != null) {
                        startActivity(wild);
                        return;
                    }
                } catch (Exception ignored) {
                }

                // 4) built-in player
                try {
                    Intent i = new Intent(MainActivity.this, PlayerActivity.class);
                    i.putExtra("url", clean);
                    if (sub != null) i.putExtra("sub", sub);
                    startActivity(i);
                } catch (Exception ignored) {
                }
            }
        });
    }

    private void hideSystemUi() {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            getWindow().getInsetsController().hide(android.view.WindowInsets.Type.systemBars());
        } else {
            web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    private void showSystemUi() {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            getWindow().getInsetsController().show(WindowInsets.Type.systemBars());
        } else {
            web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    public class JsBridge {
        @JavascriptInterface
        public void playVideo(String url) {
            openExternalOrInternalPlayer(url);
        }

        @JavascriptInterface
        public void playVideoWithSub(String url, String sub) {
            openExternalOrInternalPlayer(url, sub);
        }

        @JavascriptInterface
        public void setFullscreen(final boolean on) {
            playerFullscreen = on;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (on) {
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
                        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                        hideSystemUi();
                    } else {
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                        showSystemUi();
                    }
                }
            });
        }
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            chromeClient.onHideCustomView();
            return;
        }
        if (playerFullscreen) {
            playerFullscreen = false;
            if (web != null) web.evaluateJavascript("if(typeof exitPlayerFullscreen==='function')exitPlayerFullscreen();", null);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
            showSystemUi();
            return;
        }
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        confirmExit();
    }

    private void confirmExit() {
        new AlertDialog.Builder(this)
            .setTitle("خروج")
            .setMessage("آیا می‌خواهید از برنامه خارج شوید؟")
            .setPositiveButton("بله", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int w) {
                    finish();
                }
            })
            .setNegativeButton("خیر", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface d, int w) {
                    d.dismiss();
                }
            })
            .setCancelable(false)
            .show();
    }

    @Override
    protected void onDestroy() {
        if (customView != null) {
            FrameLayout decor = (FrameLayout) getWindow().getDecorView();
            decor.removeView(customView);
            customView = null;
        }
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}

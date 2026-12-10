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
                if (url == null) return true;
                if (url.startsWith("file://")) return false;

                Uri u = Uri.parse(url);
                String host = u.getHost();
                if (host != null && (host.equals(SITE_HOST) || host.endsWith(".pages.dev") || host.endsWith("mylib-site.pages.dev"))) {
                    return false;
                }

                // vlc://<video url> -> open directly in VLC
                if (url.startsWith("vlc://")) {
                    String target = url.substring("vlc://".length());
                    openInVlc(target);
                    return true;
                }

                // intent://... -> resolve (used for Android "open in VLC")
                if (url.startsWith("intent:")) {
                    try {
                        Intent intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        if (getPackageManager().resolveActivity(intent, 0) != null) {
                            startActivity(intent);
                        } else {
                            Uri data = intent.getData();
                            if (data != null) {
                                Intent fallback = new Intent(Intent.ACTION_VIEW, data);
                                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                try { startActivity(fallback); } catch (Exception ignored) {}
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

    private void openInVlc(String target) {
        Uri uri = Uri.parse(target);
        Intent vlc = new Intent(Intent.ACTION_VIEW);
        vlc.setPackage("org.videolan.vlc");
        vlc.setDataAndType(uri, "video/*");
        vlc.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(vlc);
            return;
        } catch (ActivityNotFoundException ignored) {
        } catch (Exception ignored) {
        }
        // fallback: any video player / browser
        Intent any = new Intent(Intent.ACTION_VIEW, uri);
        any.setDataAndType(uri, "video/*");
        any.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(any); } catch (Exception ignored) {}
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
            // Prefer an external player (VLC etc.) so embedded subtitles work.
            // Pick a MIME type by extension so the system/VLC picks the right decoder.
            String mime = mimeFor(url);
            Uri uri = Uri.parse(url);
            Intent vlc = new Intent(Intent.ACTION_VIEW);
            vlc.setPackage("org.videolan.vlc");
            vlc.setDataAndType(uri, mime);
            vlc.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                startActivity(vlc);
                return;
            } catch (ActivityNotFoundException ignored) {
            } catch (Exception ignored) {
            }
            Intent any = new Intent(Intent.ACTION_VIEW, uri);
            any.setDataAndType(uri, mime);
            any.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                if (getPackageManager().resolveActivity(any, 0) != null) {
                    startActivity(any);
                    return;
                }
            } catch (Exception ignored) {
            }
            // Fallback to the built-in player.
            Intent i = new Intent(MainActivity.this, PlayerActivity.class);
            i.putExtra("url", url);
            startActivity(i);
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

        @JavascriptInterface
        public void setFullscreen(boolean on) {
            playerFullscreen = on;
            runOnUiThread(new Runnable() {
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
                public void onClick(DialogInterface d, int w) {
                    finish();
                }
            })
            .setNegativeButton("خیر", new DialogInterface.OnClickListener() {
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

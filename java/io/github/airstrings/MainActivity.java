package io.github.airstrings;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/** Shows the instrument (assets/web) in a full-screen WebView, with no network access. */
public class MainActivity extends Activity {
    private static final String TAG = "AirStrings";
    // Reserved by Google for app-local content. https, so the page may use the camera.
    private static final String HOST = "appassets.androidplatform.net";
    private static final String CAMERA = PermissionRequest.RESOURCE_VIDEO_CAPTURE;
    private static final int ASK_CAMERA = 1;

    private WebView web;
    private PermissionRequest waiting;
    private final Tracker tracker = new Tracker(this);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        web = new WebView(this);
        web.setBackgroundColor(0xff05060a);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setTextZoom(100);
        web.setWebViewClient(new LocalFiles());
        web.setWebChromeClient(new Chrome());
        web.addJavascriptInterface(new Bridge(), "AirStringsApp");
        setContentView(web);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) hideBars();
    }

    @SuppressWarnings("deprecation")
    private void hideBars() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    // Stop and start, not pause and resume: the camera permission dialog pauses
    // the activity, and the page must keep running behind it.
    @Override
    protected void onStart() {
        super.onStart();
        web.onResume();
    }

    @Override
    protected void onStop() {
        web.onPause();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        tracker.stop();
        web.destroy();
        web = null;
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != ASK_CAMERA || waiting == null) return;
        PermissionRequest request = waiting;
        waiting = null;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) request.grant(new String[] {CAMERA});
        else request.deny();
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean camera = false;
            for (String resource : request.getResources()) camera |= CAMERA.equals(resource);
            if (!camera || !HOST.equals(request.getOrigin().getHost())) {
                request.deny();
            } else if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[] {CAMERA});
            } else {
                if (waiting != null) waiting.deny();
                waiting = request;
                requestPermissions(new String[] {Manifest.permission.CAMERA}, ASK_CAMERA);
            }
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request == waiting) waiting = null;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            Log.i(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
            return true;
        }
    }

    /** Serves assets/web as https://HOST/ and refuses everything else. */
    private class LocalFiles extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String scheme = url.getScheme();
            if ("blob".equals(scheme) || "data".equals(scheme)) return null;
            String path = url.getPath();
            if ("https".equals(scheme) && HOST.equals(url.getHost()) && path != null && !path.contains("..")) {
                try {
                    InputStream file = getAssets().open("web" + path, android.content.res.AssetManager.ACCESS_STREAMING);
                    return respond(200, "OK", type(path), file);
                } catch (IOException missing) {
                    Log.w(TAG, "No such file: " + path);
                    return respond(404, "Not Found", "text/plain", new ByteArrayInputStream(new byte[0]));
                }
            }
            return respond(403, "Blocked", "text/plain", new ByteArrayInputStream(new byte[0]));
        }

        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return !HOST.equals(Uri.parse(url).getHost());
        }

        private WebResourceResponse respond(int status, String reason, String type, InputStream body) {
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-store"); // the files are local already
            boolean text = type.startsWith("text/");
            return new WebResourceResponse(type, text ? "utf-8" : null, status, reason, headers, body);
        }

        private String type(String path) {
            if (path.endsWith(".html")) return "text/html";
            if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
            if (path.endsWith(".wasm")) return "application/wasm";
            if (path.endsWith(".mp3")) return "audio/mpeg";
            if (path.endsWith(".woff2")) return "font/woff2";
            return "application/octet-stream";
        }
    }

    /** Hands one line of JSON (or null) from the tracker to the page. */
    void answer(final String json) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (web != null) web.evaluateJavascript("airStringsTracked(" + json + ")", null);
            }
        });
    }

    private class Bridge {
        @JavascriptInterface
        public void startTracker() {
            tracker.start();
        }

        /** One camera frame: base64 of a width x height I420 picture. */
        @JavascriptInterface
        public void track(String pixels, int width, int height) {
            tracker.track(pixels, width, height);
        }

        /** Saves a PNG in the gallery, under Pictures/Air Strings. */
        @JavascriptInterface
        public boolean savePicture(String base64) {
            ContentResolver files = getContentResolver();
            ContentValues entry = new ContentValues();
            entry.put(MediaStore.MediaColumns.DISPLAY_NAME, "air-strings-" + System.currentTimeMillis() + ".png");
            entry.put(MediaStore.MediaColumns.MIME_TYPE, "image/png");
            entry.put("relative_path", "Pictures/Air Strings");
            Uri target = null;
            try {
                byte[] png = Base64.decode(base64, Base64.DEFAULT);
                target = files.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, entry);
                if (target == null) return false;
                try (OutputStream out = files.openOutputStream(target)) {
                    out.write(png);
                }
                return true;
            } catch (Exception e) {
                Log.e(TAG, "Saving the picture failed", e);
                if (target != null) files.delete(target, null, null);
                return false;
            }
        }
    }
}

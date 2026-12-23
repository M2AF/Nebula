package com.gemmaharness.remote;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedDispatcher;

import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;

import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.ArrayList;
import java.util.UUID;

/**
 * Nebula on the phone: a WebView that shows the chat page served by the Harness on the user's PC, reached
 * through Tailscale. The app remembers the PC from the pairing QR, opens straight into the chat, and adds what a
 * web page cannot do on its own over plain http: scanning the QR, recording voice, and saving pictures.
 *
 * Only the paired PC's two addresses (the chat and its Agent Office) and this app's own start page are ever loaded;
 * any other link opens in the phone's browser. A pairing link is accepted only for a Tailscale address.
 */
public class MainActivity extends Activity {
    private static final String START_PAGE = "file:///android_asset/start.html";
    private static final int PICK_FILES = 1;
    private static final int RECORD_PERMISSION = 2;
    private static final int SAMPLE_RATE = 16000;

    private WebView web;
    private android.widget.FrameLayout frame;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> fileCallback;
    private AudioRecord recorder;
    private Thread recordThread;
    private ByteArrayOutputStream recorded;
    private volatile boolean recordingNow;
    private final LinkedHashMap<String, PendingDownload> downloads = new LinkedHashMap<>();
    private static class PendingDownload {
        Uri uri; OutputStream out; long expected; long written;
        PendingDownload(Uri uri, OutputStream out, long expected) { this.uri=uri; this.out=out; this.expected=expected; }
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("gemma", MODE_PRIVATE);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#17181c"));
        // Edge to edge: the page sits inside a frame padded clear of the status bar, navigation bar and keyboard (a
        // WebView ignores its own padding). The frame shows the theme color behind the bars.
        frame = new android.widget.FrameLayout(this);
        frame.setBackgroundColor(Color.parseColor("#17181c"));
        frame.addView(web, new android.widget.FrameLayout.LayoutParams(-1, -1));
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            int types = WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout();
            android.graphics.Insets bars = insets.getInsets(types);
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(frame);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportMultipleWindows(false);
        web.addJavascriptInterface(new Bridge(), "GemmaNative");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }

        if (!handlePairIntent(getIntent())) openHome();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handlePairIntent(intent);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() { goBack(); }

    private void goBack() {
        web.evaluateJavascript("window.gemmaBack ? window.gemmaBack() : false", value -> {
            if ("true".equals(value)) return;
            if (web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
        });
    }

    private String base() { return prefs.getString("base", ""); }

    private void openHome() {
        String base = base();
        web.loadUrl(base.isEmpty() ? START_PAGE : base + "/app");
    }

    // ---------- Pairing ----------

    private boolean handlePairIntent(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data == null || !"gemmaharness".equals(data.getScheme())) return false;
        return pair(data.toString());
    }

    /** gemmaharness://pair?u=http://100.x.y.z:47821&c=CODE&n=PC — remember the PC and let the page finish pairing. */
    private boolean pair(String link) {
        try {
            Uri uri = Uri.parse(link);
            if (!"gemmaharness".equals(uri.getScheme()) || !"pair".equals(uri.getHost())) throw new IllegalArgumentException();
            Uri target = Uri.parse(uri.getQueryParameter("u"));
            String code = uri.getQueryParameter("c");
            if (code == null || !code.matches("[A-Za-z0-9_-]{16,64}")) throw new IllegalArgumentException();
            if (!"http".equals(target.getScheme()) && !"https".equals(target.getScheme())) throw new IllegalArgumentException();
            if (!isTailscaleHost(target.getHost()) || target.getPort() <= 0) {
                showStart("That QR code points outside your Tailscale network, so it was not used.");
                return true;
            }
            String base = target.getScheme() + "://" + target.getHost() + ":" + target.getPort();
            prefs.edit().putString("base", base).putString("pc", String.valueOf(uri.getQueryParameter("n"))).apply();
            web.loadUrl(base + "/app#pair=" + code);
            return true;
        } catch (RuntimeException error) {
            showStart("That is not a Nebula pairing code. On your PC, open Settings → Phone → Pair a phone.");
            return true;
        }
    }

    /** Tailscale addresses: 100.64.0.0/10, or a MagicDNS name under ts.net. */
    static boolean isTailscaleHost(String host) {
        if (host == null) return false;
        if (host.endsWith(".ts.net")) return true;
        String[] parts = host.split("\\.");
        if (parts.length != 4) return false;
        try {
            int a = Integer.parseInt(parts[0]);
            int b = Integer.parseInt(parts[1]);
            for (String part : parts) { int value = Integer.parseInt(part); if (value < 0 || value > 255) return false; }
            return a == 100 && b >= 64 && b <= 127;
        } catch (NumberFormatException error) {
            return false;
        }
    }

    private void scan() {
        GmsBarcodeScannerOptions options = new GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build();
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener(barcode -> pair(String.valueOf(barcode.getRawValue())))
            .addOnFailureListener(error -> showStart("The scanner could not start: " + error.getMessage()));
    }

    private void showStart(String message) {
        try {
            web.loadUrl(START_PAGE + (message == null ? "" : "#" + URLEncoder.encode(message, "UTF-8").replace("+", "%20")));
        } catch (java.io.UnsupportedEncodingException error) {
            web.loadUrl(START_PAGE);
        }
    }

    /** True for a page the app may show: its start page, or the paired PC's chat or Agent Office. */
    private boolean allowed(Uri uri) {
        String url = uri.toString();
        if (url.startsWith(START_PAGE)) return true;
        String base = base();
        if (base.isEmpty()) return false;
        Uri paired = Uri.parse(base);
        return paired.getHost() != null && paired.getHost().equals(uri.getHost()) && paired.getScheme().equals(uri.getScheme())
            && (uri.getPort() == paired.getPort() || uri.getPort() == paired.getPort() + 1);
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (allowed(uri)) return false;
            if ("gemmaharness".equals(uri.getScheme())) { pair(uri.toString()); return true; }
            if ("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (RuntimeException ignored) { }
            }
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame() || request.getUrl().toString().startsWith(START_PAGE)) return;
            String pc = prefs.getString("pc", "your PC");
            showStart("offline:Can't reach " + pc + ". Check that Tailscale is on (on this phone and the PC), the PC is awake, and Nebula is open with phone access on.");
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("*/*");
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(Intent.createChooser(pick, "Attach"), PICK_FILES);
            } catch (RuntimeException error) {
                fileCallback = null;
                return false;
            }
            return true;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILES || fileCallback == null) return;
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                picked = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < picked.length; i++) picked[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                picked = new Uri[] { data.getData() };
            }
        }
        fileCallback.onReceiveValue(picked);
        fileCallback = null;
    }

    // ---------- Voice ----------

    private boolean startRecording() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, RECORD_PERMISSION));
            return false;
        }
        if (recordingNow) return true;
        int size = Math.max(AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), 8192);
        try {
            recorder = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size);
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) { recorder.release(); recorder = null; return false; }
            recorded = new ByteArrayOutputStream();
            recorder.startRecording();
        } catch (SecurityException | IllegalStateException error) {
            return false;
        }
        recordingNow = true;
        final AudioRecord source = recorder;
        recordThread = new Thread(() -> {
            byte[] buffer = new byte[size];
            // Five minutes at most, like the PC.
            int limit = SAMPLE_RATE * 2 * 300;
            while (recordingNow) {
                int read = source.read(buffer, 0, buffer.length);
                if (read > 0 && recorded.size() < limit) recorded.write(buffer, 0, read);
            }
        });
        recordThread.start();
        return true;
    }

    private String stopRecording() {
        if (!recordingNow) return "";
        recordingNow = false;
        try { recordThread.join(1500); } catch (InterruptedException ignored) { }
        try { recorder.stop(); } catch (IllegalStateException ignored) { }
        recorder.release();
        recorder = null;
        byte[] pcm = recorded.toByteArray();
        recorded = null;
        if (pcm.length < 1000) return "";
        return Base64.encodeToString(wav(pcm), Base64.NO_WRAP);
    }

    /** 16-bit mono PCM wrapped in a WAV header, which the PC decodes before transcribing. */
    static byte[] wav(byte[] pcm) {
        ByteBuffer header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
        header.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt(36 + pcm.length).put("WAVE".getBytes(StandardCharsets.US_ASCII));
        header.put("fmt ".getBytes(StandardCharsets.US_ASCII)).putInt(16).putShort((short) 1).putShort((short) 1)
            .putInt(SAMPLE_RATE).putInt(SAMPLE_RATE * 2).putShort((short) 2).putShort((short) 16);
        header.put("data".getBytes(StandardCharsets.US_ASCII)).putInt(pcm.length);
        byte[] out = new byte[44 + pcm.length];
        System.arraycopy(header.array(), 0, out, 0, 44);
        System.arraycopy(pcm, 0, out, 44, pcm.length);
        return out;
    }

    // ---------- Pictures ----------

    private boolean saveImage(String base64, String name) {
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            String safe = name == null ? "gemma.png" : name.replaceAll("[^A-Za-z0-9._-]", "_");
            if (!safe.toLowerCase().endsWith(".png")) safe += ".png";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, safe);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
            values.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Nebula");
            Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) return false;
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) return false;
                out.write(bytes);
            }
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    // Stream arbitrary files into Downloads/Nebula without passing a whole video/archive through JS at once.
    private synchronized String beginDownload(String name, String mime, long size) {
        if (size < 0 || size > 256L*1024*1024 || downloads.size() >= 2) return "";
        Uri uri = null;
        try {
            String safe = name == null ? "nebula-file" : name.replaceAll("[\\\\/<>:\"|?*\\x00-\\x1f]", "_").replaceAll("[. ]+$", "");
            if (safe.isEmpty() || safe.equals(".") || safe.equals("..")) safe = "nebula-file";
            if (safe.length() > 180) safe = safe.substring(0,180);
            if (mime == null || !mime.matches("[a-zA-Z0-9.+-]+/[a-zA-Z0-9.+-]+")) mime = "application/octet-stream";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Nebula");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) return "";
            OutputStream out = getContentResolver().openOutputStream(uri);
            if (out == null) { getContentResolver().delete(uri,null,null); return ""; }
            String token = UUID.randomUUID().toString(); downloads.put(token,new PendingDownload(uri,out,size)); return token;
        } catch (Exception error) { if(uri!=null)try{getContentResolver().delete(uri,null,null);}catch(Exception ignored){} return ""; }
    }
    private synchronized boolean writeDownload(String token, String base64) {
        PendingDownload pending = downloads.get(token);
        if (pending == null) return false;
        try {
            if (base64 == null || base64.length() > 524288) throw new IllegalArgumentException();
            byte[] bytes = Base64.decode(base64,Base64.DEFAULT);
            if (pending.written + bytes.length > pending.expected) throw new IllegalArgumentException();
            pending.out.write(bytes); pending.written += bytes.length; return true;
        } catch (Exception error) { abortDownload(token); return false; }
    }
    private synchronized boolean finishDownload(String token) {
        PendingDownload pending = downloads.get(token);
        if (pending == null) return false;
        try {
            if(pending.written != pending.expected) throw new IllegalStateException();
            pending.out.close(); ContentValues values = new ContentValues(); values.put(MediaStore.Downloads.IS_PENDING,0);
            if(getContentResolver().update(pending.uri,values,null,null)!=1)throw new IllegalStateException();
            downloads.remove(token);return true;
        } catch (Exception error) { abortDownload(token); return false; }
    }
    private synchronized void abortDownload(String token) {
        PendingDownload pending = downloads.remove(token); if(pending==null)return;
        try{pending.out.close();}catch(Exception ignored){}try{getContentResolver().delete(pending.uri,null,null);}catch(Exception ignored){}
    }
    private synchronized void closeDownloads() { for(String token:new ArrayList<>(downloads.keySet()))abortDownload(token); }

    /** What the page may ask of the app. */
    private class Bridge {
        @JavascriptInterface public void scan() { runOnUiThread(MainActivity.this::scan); }
        @JavascriptInterface public void retry() { runOnUiThread(MainActivity.this::openHome); }
        @JavascriptInterface public boolean paired() { return !base().isEmpty(); }
        @JavascriptInterface public String pcName() { return prefs.getString("pc", ""); }
        @JavascriptInterface public void forget() {
            prefs.edit().clear().apply();
            runOnUiThread(() -> {
                android.webkit.WebStorage.getInstance().deleteAllData();
                android.webkit.CookieManager.getInstance().removeAllCookies(null);
                web.clearHistory();
                showStart(null);
            });
        }
        /** The page's background color, shown behind the status and navigation bars, with icons that stay readable. */
        @JavascriptInterface public void setBarColor(String hex) {
            if (hex == null || !hex.matches("#[0-9a-fA-F]{6}")) return;
            int color = Color.parseColor(hex);
            boolean light = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) / 255 > 0.5;
            runOnUiThread(() -> {
                frame.setBackgroundColor(color);
                web.setBackgroundColor(color);
                if (Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null) {
                    int mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    getWindow().getInsetsController().setSystemBarsAppearance(light ? mask : 0, mask);
                }
            });
        }
        @JavascriptInterface public boolean startRecording() { return MainActivity.this.startRecording(); }
        @JavascriptInterface public String stopRecording() { return MainActivity.this.stopRecording(); }
        @JavascriptInterface public boolean saveImage(String base64, String name) { return MainActivity.this.saveImage(base64, name); }
        @JavascriptInterface public String beginDownload(String name, String mime, long size) { return MainActivity.this.beginDownload(name,mime,size); }
        @JavascriptInterface public boolean writeDownload(String token, String base64) { return MainActivity.this.writeDownload(token,base64); }
        @JavascriptInterface public boolean finishDownload(String token) { return MainActivity.this.finishDownload(token); }
        @JavascriptInterface public void abortDownload(String token) { MainActivity.this.abortDownload(token); }
    }

    @Override
    protected void onDestroy() {
        if (recordingNow) stopRecording();
        closeDownloads();
        web.destroy();
        super.onDestroy();
    }
}

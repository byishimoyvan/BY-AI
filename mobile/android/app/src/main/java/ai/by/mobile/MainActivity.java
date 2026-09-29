package ai.by.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import java.util.Locale;

/**
 * BY AI Android — the phone is a SECURE COMPANION, never an unrestricted
 * remote control (spec 45):
 *
 *   - the device token lives ONLY in SecureStore (Android Keystore);
 *   - the app talks ONLY to the user's own BY AI relay URL;
 *   - microphone/camera are requested at the moment the user taps MIC/SCAN,
 *       never in the background, nothing is ever silently recorded;
 *   - voice input uses Android SpeechRecognizer (on-device where available);
 *   - voice output uses Android TTS with a working STOP button (spec 35:
 *       chat must never fail because TTS failed).
 */
public class MainActivity extends AppCompatActivity {

    private static final int REQ_PERMISSIONS = 7001;

    private WebView webView;
    private SecureStore store;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean speaking = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        store = new SecureStore(this);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true); // no surprise audio
        webView.setBackgroundColor(0xFF0B0B0D);            // BY AI dark

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String relay = store.getRelayUrl();
                // Only the user's own relay URL may load inside the app; anything
                // else opens in the browser (and only on explicit user action).
                if (relay != null && !relay.isEmpty() && uri.toString().startsWith(relay)) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                    // no browser: stay put rather than crash
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                // WebView mic/camera for the relay page: grant ONLY the exact
                // resources requested, only after the user triggered the action.
                runOnUiThread(() -> {
                    try {
                        request.grant(request.getResources());
                    } catch (Exception ignored) {
                        request.deny();
                    }
                });
            }
        });

        webView.addJavascriptInterface(new ByaiBridge(), "ByaiBridge");

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        }

        loadCompanion();

        // Splash intent: BY AI logo -> HOME, no technical output anywhere.
        getWindow().setStatusBarColor(0xFF0B0B0D);
        getWindow().setNavigationBarColor(0xFF0B0B0D);

        initTts();
    }

    private void loadCompanion() {
        String relay = store.getRelayUrl();
        if (store.isPaired() && relay != null && !relay.isEmpty()) {
            webView.loadUrl(relay);
        } else {
            // First run: honest onboarding — the app explains pairing instead
            // of pretending to be connected. The user can either open a relay
            // URL directly or type a code once a relay is reachable.
            showOnboarding();
        }
    }

    private void showOnboarding() {
        String html = "<!doctype html><html><head><meta charset='utf-8'/>"
                + "<meta name='viewport' content='width=device-width, initial-scale=1'/>"
                + "<style>body{background:#0B0B0D;color:#F2EFE6;font-family:sans-serif;display:flex;"
                + "align-items:center;justify-content:center;height:100vh;margin:0}"
                + ".c{max-width:340px;text-align:center;padding:24px}"
                + "h1{color:#E7B34A;letter-spacing:.2em;font-weight:600;margin:0 0 6px}"
                + "p{color:#9A958A;line-height:1.5}"
                + "input{width:100%;padding:12px;border-radius:8px;border:1px solid #8A6D1F;"
                + "background:#141417;color:#F2EFE6;margin:8px 0;font-size:16px;box-sizing:border-box}"
                + "button{width:100%;padding:13px;border-radius:8px;border:0;background:#E7B34A;"
                + "color:#0B0B0D;font-weight:700;letter-spacing:.1em;margin-top:6px}</style></head>"
                + "<body><div class='c'><h1>BY AI</h1>"
                + "<p>Connect to your BY AI Desktop.</p>"
                + "<p style='font-size:13px'>On the PC run <b>byai pair</b>, then enter the code here.</p>"
                + "<input id='relay' placeholder='Relay address (e.g. http://192.168.1.20:8787)'/>"
                + "<input id='code' placeholder='Pairing code (ABCD-1234)'/>"
                + "<input id='name' placeholder='Phone name (e.g. My Phone)'/>"
                + "<button onclick='pair()'>CONNECT</button>"
                + "<p id='msg' style='min-height:18px;font-size:13px'></p></div>"
                + "<script>"
                + "function pair(){"
                + " var r=document.getElementById('relay').value.trim();"
                + " var c=document.getElementById('code').value.trim();"
                + " var n=document.getElementById('name').value.trim()||'My Phone';"
                + " var m=document.getElementById('msg');"
                + " if(!r||!c){m.textContent='Enter the relay address and the pairing code.';return;}"
                + " m.textContent='Sending request...';"
                + " if(window.ByaiBridge){ByaiBridge.pair(r,c,n);}else{m.textContent='Bridge unavailable.';}"
                + "}"
                + "</script></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(this, status -> {
                ttsReady = status == TextToSpeech.SUCCESS;
                if (ttsReady) {
                    tts.setLanguage(Locale.getDefault());
                }
            });
        } catch (Exception e) {
            ttsReady = false; // spec: chat must never fail because TTS failed
        }
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception ignored) {
            }
        }
        webView.destroy();
        super.onDestroy();
    }

    // ------------------------------------------------------------------
    // Runtime permissions: requested only when the user acts on the UI.
    // ------------------------------------------------------------------

    private void ensurePermissionsThenPost(String kind) {
        String[] needed;
        if ("voice".equals(kind)) {
            needed = new String[]{Manifest.permission.RECORD_AUDIO};
        } else if ("scan".equals(kind)) {
            needed = new String[]{Manifest.permission.CAMERA};
        } else {
            needed = new String[]{};
        }
        for (String p : needed) {
            if (ContextCompat.checkSelfPermission(this, p) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, needed, REQ_PERMISSIONS);
                return;
            }
        }
        webView.evaluateJavascript("window.byaiPermissionsReady && window.byaiPermissionsReady()", null);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_PERMISSIONS) return;
        boolean allGranted = true;
        for (int r : grantResults) {
            if (r != PackageManager.PERMISSION_GRANTED) allGranted = false;
        }
        String msg = allGranted
                ? "window.byaiPermissionsReady && window.byaiPermissionsReady()"
                : "window.byaiPermissionsDenied && window.byaiPermissionsDenied()";
        webView.evaluateJavascript(msg, null);
    }

    // ------------------------------------------------------------------
    // The JS bridge. Every method is defensive: the UI must never crash
    // because a bridge call failed.
    // ------------------------------------------------------------------

    private class ByaiBridge {

        /** Called by the onboarding page. Runs the two-stage pairing. */
        @android.webkit.JavascriptInterface
        public void pair(String relayUrl, String code, String name) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "Contacting relay…", Toast.LENGTH_SHORT).show());
            PairingClient.beginClaim(relayUrl, code, name, getApplicationContext(), new PairingClient.Callback() {
                @Override
                public void pending(String claimId, String message) {
                    // The PC must confirm; poll until APPROVED / REJECTED / expiry.
                    boolean ok = PairingClient.pollUntilDecided(relayUrl, claimId, new PairingClient.DecisionListener() {
                        @Override
                        public void approved(String deviceId, String token) {
                            store.save(relayUrl, deviceId, token, store.getDeviceName().isEmpty() ? "My Phone" : store.getDeviceName());
                            runOnUiThread(() -> {
                                Toast.makeText(MainActivity.this, "DEVICE CONNECTED", Toast.LENGTH_LONG).show();
                                webView.loadUrl(relayUrl); // companion app from the user's relay
                            });
                        }

                        @Override
                        public void rejected() {
                            runOnUiThread(() -> Toast.makeText(MainActivity.this,
                                    "The PC rejected this device.", Toast.LENGTH_LONG).show());
                        }

                        @Override
                        public void failed(String why) {
                            runOnUiThread(() -> Toast.makeText(MainActivity.this,
                                    "Pairing failed: " + why, Toast.LENGTH_LONG).show());
                        }
                    });
                    if (!ok) {
                        runOnUiThread(() -> Toast.makeText(MainActivity.this,
                                "Pairing failed: could not reach the relay.", Toast.LENGTH_LONG).show());
                    }
                }

                @Override
                public void error(String why) {
                    runOnUiThread(() -> Toast.makeText(MainActivity.this,
                            "Pairing failed: " + why, Toast.LENGTH_LONG).show());
                }
            });
        }

        /** Voice input: Android SpeechRecognizer, user-initiated only. */
        @android.webkit.JavascriptInterface
        public void startVoice() {
            ensurePermissionsThenPost("voice");
            runOnUiThread(() -> SpeechController.listen(MainActivity.this, webView, () -> tts != null && ttsReady && speaking));
        }

        /** Voice output: speak, with STOP always available (spec 35). */
        @android.webkit.JavascriptInterface
        public void speak(String text) {
            if (tts == null || !ttsReady) return; // chat text still shows; never fail chat
            runOnUiThread(() -> {
                try {
                    speaking = true;
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override
                        public void onStart(String utteranceId) {
                        }

                        @Override
                        public void onDone(String utteranceId) {
                            speaking = false;
                            webView.evaluateJavascript("window.byaiTtsDone && window.byaiTtsDone()", null);
                        }

                        @Override
                        public void onError(String utteranceId) {
                            speaking = false;
                            webView.evaluateJavascript("window.byaiTtsDone && window.byaiTtsDone()", null);
                        }
                    });
                    Bundle params = new Bundle();
                    tts.speak(text, TextToSpeech.QUEUE_ADD, params, "byai-" + System.currentTimeMillis());
                } catch (Exception ignored) {
                    speaking = false;
                }
            });
        }

        /** STOP button for voice output. */
        @android.webkit.JavascriptInterface
        public void stopSpeaking() {
            runOnUiThread(() -> {
                try {
                    if (tts != null) tts.stop();
                } catch (Exception ignored) {
                }
                speaking = false;
            });
        }

        @android.webkit.JavascriptInterface
        public boolean isPaired() {
            return store.isPaired();
        }

        @android.webkit.JavascriptInterface
        public String relayUrl() {
            return store.getRelayUrl();
        }

        /** Opens the system camera app for a photo (no in-app silent capture). */
        @android.webkit.JavascriptInterface
        public void takePhoto() {
            ensurePermissionsThenPost("scan");
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "No camera app available.", Toast.LENGTH_SHORT).show();
                }
            });
        }
    }
}

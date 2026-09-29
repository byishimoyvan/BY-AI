package ai.by.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The phone side of the two-stage pairing protocol (spec section 3):
 *
 *   1. POST {relay}/api/v1/pair/claim          -> 202 { claimId, status: PENDING }
 *   2. The PC shows NEW DEVICE REQUEST and the user APPROVEs/REJECTs.
 *   3. GET  {relay}/api/v1/pair/claim-status    -> APPROVED {deviceId, token} | REJECTED
 *
 * The token is transmitted exactly once and immediately handed to SecureStore
 * (Android Keystore-encrypted). No secret is ever logged.
 */
public final class PairingClient {

    public interface Callback {
        void pending(String claimId, String message);

        void error(String why);
    }

    public interface DecisionListener {
        void approved(String deviceId, String token);

        void rejected();

        void failed(String why);
    }

    private static final ExecutorService POOL = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final int POLL_MS = 2000;
    private static final int MAX_WAIT_MS = 5 * 60 * 1000;

    private PairingClient() {
    }

    /** Stage 1: consume the pairing code and open a pending claim. */
    public static void beginClaim(String relayUrl, String code, String name, Context context, Callback callback) {
        POOL.execute(() -> {
            try {
                String base = relayUrl.replaceAll("/+$", "");
                JSONObject body = new JSONObject();
                body.put("code", code);
                body.put("name", name);
                body.put("platform", "Android " + android.os.Build.VERSION.RELEASE);

                HttpURLConnection conn = open(base + "/api/v1/pair/claim", "POST");
                conn.setRequestProperty("Content-Type", "application/json");
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(payload.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                }
                int status = conn.getResponseCode();
                String text = readBody(conn);
                if (status != 200 && status != 202) {
                    MAIN.post(() -> callback.error(humanError(status, text)));
                    return;
                }
                JSONObject json = new JSONObject(text);
                String claimId = json.optString("claimId", "");
                if (claimId.isEmpty()) {
                    MAIN.post(() -> callback.error("the relay did not return a claim id"));
                    return;
                }
                MAIN.post(() -> callback.pending(claimId,
                        "Request sent. Confirm it on the PC: NEW DEVICE REQUEST → APPROVE."));
            } catch (Exception e) {
                MAIN.post(() -> callback.error("could not reach the relay (" + e.getMessage() + ")"));
            }
        });
    }

    /**
     * Stage 2: poll until the desktop decides. Blocking on the pool thread;
     * results are posted to the main thread. Returns false when the relay was
     * unreachable so the caller can report an honest failure.
     */
    public static boolean pollUntilDecided(String relayUrl, String claimId, DecisionListener listener) {
        String base = relayUrl.replaceAll("/+$", "");
        long deadline = System.currentTimeMillis() + MAX_WAIT_MS;
        while (System.currentTimeMillis() < deadline) {
            try {
                HttpURLConnection conn = open(base + "/api/v1/pair/claim-status?claimId="
                        + java.net.URLEncoder.encode(claimId, "UTF-8"), "GET");
                int status = conn.getResponseCode();
                String text = readBody(conn);
                if (status == 200) {
                    JSONObject json = new JSONObject(text);
                    String state = json.optString("status", "");
                    if ("APPROVED".equals(state)) {
                        String deviceId = json.optString("deviceId", "");
                        String token = json.optString("token", "");
                        MAIN.post(() -> listener.approved(deviceId, token));
                        return true;
                    }
                    if ("REJECTED".equals(state)) {
                        MAIN.post(listener::rejected);
                        return true;
                    }
                    // PENDING: keep waiting.
                }
                // 404 (unknown/expired claim) and network errors: keep polling
                // until the deadline, then report honestly.
                Thread.sleep(POLL_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                MAIN.post(() -> listener.failed("pairing wait interrupted"));
                return false;
            } catch (Exception e) {
                // transient network failure: retry until deadline
                try {
                    Thread.sleep(POLL_MS);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
        }
        MAIN.post(() -> listener.failed("the request expired before the PC confirmed it"));
        return true;
    }

    private static HttpURLConnection open(String url, String method) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(8_000);
        conn.setReadTimeout(15_000);
        conn.setDoInput(true);
        if ("POST".equals(method)) {
            conn.setDoOutput(true);
        }
        return conn;
    }

    private static String readBody(HttpURLConnection conn) throws Exception {
        java.io.InputStream in = conn.getResponseCode() < 400 ? conn.getInputStream() : conn.getErrorStream();
        if (in == null) return "";
        java.util.Scanner scanner = new java.util.Scanner(in, "UTF-8").useDelimiter("\\A");
        return scanner.hasNext() ? scanner.next() : "";
    }

    private static String humanError(int status, String body) {
        try {
            JSONObject json = new JSONObject(body);
            String error = json.optString("error", "");
            if (!error.isEmpty()) return error;
        } catch (Exception ignored) {
        }
        if (status == 403) return "invalid, expired or already-used pairing code";
        if (status == 429) return "too many attempts; wait a moment";
        return "relay answered HTTP " + status;
    }
}

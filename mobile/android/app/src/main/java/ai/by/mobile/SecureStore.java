package ai.by.mobile;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;

/**
 * Secure device storage (spec 50: never store secrets in plaintext).
 *
 * The device token, device id and relay URL live in EncryptedSharedPreferences
 * (Android Keystore master key, AES-256 GCM). No secret is ever written to
 * logs, notifications, URLs or the QR payload.
 */
public final class SecureStore {
    private static final String FILE = "byai_secure_store";
    private static final String KEY_TOKEN = "byai.token";
    private static final String KEY_DEVICE_ID = "byai.deviceId";
    private static final String KEY_RELAY_URL = "byai.relayUrl";
    private static final String KEY_DEVICE_NAME = "byai.deviceName";

    private final SharedPreferences prefs;

    public SecureStore(Context context) {
        try {
            MasterKey masterKey = new MasterKey.Builder(context)
                    .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                    .build();
            this.prefs = EncryptedSharedPreferences.create(
                    context,
                    FILE,
                    masterKey,
                    EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                    EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM);
        } catch (Exception e) {
            // A broken keystore must not crash the app in a loop; fail loudly
            // and honestly instead of silently storing plaintext.
            throw new IllegalStateException("BY AI could not open its encrypted storage: " + e.getMessage(), e);
        }
    }

    public String getToken() {
        return prefs.getString(KEY_TOKEN, "");
    }

    public String getDeviceId() {
        return prefs.getString(KEY_DEVICE_ID, "");
    }

    public String getRelayUrl() {
        return prefs.getString(KEY_RELAY_URL, "");
    }

    public String getDeviceName() {
        return prefs.getString(KEY_DEVICE_NAME, "");
    }

    public void save(String relayUrl, String deviceId, String token, String deviceName) {
        prefs.edit()
                .putString(KEY_RELAY_URL, relayUrl == null ? "" : relayUrl)
                .putString(KEY_DEVICE_ID, deviceId == null ? "" : deviceId)
                .putString(KEY_TOKEN, token == null ? "" : token)
                .putString(KEY_DEVICE_NAME, deviceName == null ? "" : deviceName)
                .apply();
    }

    /** Sign out: wipes the stored credentials on the device only. */
    public void clear() {
        prefs.edit().clear().apply();
    }

    public boolean isPaired() {
        return !getToken().isEmpty() && !getDeviceId().isEmpty() && !getRelayUrl().isEmpty();
    }
}

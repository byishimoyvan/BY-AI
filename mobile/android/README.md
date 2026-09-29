# BY AI Android (mobile/android)

A real Android application that pairs with your **BY AI Desktop** and acts as
its secure companion: chat, security alerts, notifications, approvals, device
status, voice input/output.

The phone is **not** a backdoor into the PC. Every request is authenticated,
every sensitive action requires desktop-side approval, and the phone stores its
device token in **Android Keystore-encrypted storage** (EncryptedSharedPreferences) —
never plaintext.

## Status (honest)

| Piece | Status |
| --- | --- |
| Gradle project (app module, manifest, resources, icons) | PRESENT |
| Native shell (secure storage, pairing client, voice, TTS+STOP, WebView) | PRESENT (source) |
| APK | **NOT BUILT** on this PC — no Android SDK / Gradle / JDK 17 installed |
| Companion UI (chat/security/devices/approvals served by the relay) | READY (Phase 11, extended) |

`NOT BUILT` means exactly that: nobody has run a successful Gradle build here,
so BY AI will not claim the APK works. After installing the toolchain (below),
`npm run mobile:build` produces the APK and this table can be updated from
actual output.

## One-time toolchain install (Windows)

1. Install **JDK 17+** (e.g. Eclipse Temurin 17) — the Android Gradle Plugin
   refuses to run on older JVMs (this machine currently has Java 8).
2. Install **Android Studio** (or the command-line tools only) and let it
   install the SDK into `%LOCALAPPDATA%\Android\Sdk`.
3. Set the environment variable `ANDROID_HOME` to that SDK path.
4. Install a platform and build tools:
   `sdkmanager "platforms;android-34" "build-tools;34.0.0"`

## Build the APK

```powershell
cd "C:\Users\Lenovo\Desktop\BY AI\mobile\android"
gradle wrapper                # first time only (needs a local Gradle or the wrapper jar)
gradlew assembleDebug         # -> app\build\outputs\apk\debug\app-debug.apk
gradlew assembleRelease       # signed release when BYAI_RELEASE_* properties are set
```

Or from the project root: `npm run mobile:build` / `npm run mobile:debug` /
`npm run mobile:release`.

The release signing config reads `BYAI_RELEASE_STORE_FILE`,
`BYAI_RELEASE_STORE_PASSWORD`, `BYAI_RELEASE_KEY_ALIAS`, `BYAI_RELEASE_KEY_PASSWORD`
from `~/.gradle/gradle.properties` — **no keystore or password is ever committed**.

## Install on a phone

- **USB debugging (ADB):** enable Developer options on the phone, connect USB,
  then `adb install -r app\build\outputs\apk\debug\app-debug.apk`.
- **Manual:** copy the APK to the phone and open it (allow "install unknown
  apps" for your file manager). No Play Store needed for local use.

## Pair with the PC

1. Start the relay: `npm run relay:dev` (default port 8787 — never 3000).
2. Pair this desktop: `byai companion pair-desktop http://<PC-LAN-IP>:8787`
   and connect: `byai companion connect`.
3. Create a pairing code: `byai pair` (or desktop UI: **PAIR NEW PHONE**).
4. In the app: enter the relay address + code → the PC shows
   **NEW DEVICE REQUEST** → **[APPROVE]**.
5. The phone becomes `DEVICE CONNECTED`; the desktop lists it under devices.
   Both sides can revoke at any time; revocation is immediate.

## Security notes

- Device token: `EncryptedSharedPreferences` (AES-256-GCM, Keystore master key).
- No secret is ever logged, shown in a notification, embedded in a URL or QR.
- Microphone/camera are requested only at the moment you tap MIC / SCAN.
  There is **no** background recording and no wake-word capture on Android.
- The WebView loads ONLY your own relay URL; other links open in the browser.

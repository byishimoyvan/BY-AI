# PHASE: MOBILE COMPANION / ANDROID APK — REPORT

Date: 2026-09-28. Every line below reflects something that was actually built,
run, or tested in this workspace. Nothing is marked READY because it "should work".

## Status board (spec section 49)

| Area | Status | Evidence / reason |
| --- | --- | --- |
| Android project | **READY (source)** | `mobile/android/`: real Gradle project (settings/build/gradle.properties/wrapper props), app module (minSdk 24, targetSdk 34, `applicationId ai.by.mobile`), manifest with minimal honest permissions, BY AI dark+gold theme, launcher icons generated from the existing `logo/` asset at all 5 densities |
| APK | **NOT BUILT** | This PC has **no Android SDK, no Gradle, no adb, and only Java 8** (AGP requires JDK 17). `gradlew assembleDebug` was attempted and failed with `GRADLE_NOT_AVAILABLE`. The wrapper jar cannot be generated without a local Gradle/JDK 17. Exact install steps are in `mobile/android/README.md` and `byai mobile instructions`. BY AI does not claim an APK works when it was not built. |
| Desktop device service | **READY** | `CompanionManager` + `RelayCore` (Phase 11), extended this phase; 49/49 companion/relay/E2E tests pass |
| Pairing (code → desktop confirmation) | **READY (tested)** | NEW two-stage flow: `/api/v1/pair/claim` returns `202 PENDING_DESKTOP_CONFIRMATION`; the phone is registered ONLY after the desktop sends `PAIRING_DECIDE APPROVE`. Tested over real HTTP (relay.test.ts, companion-e2e.test.ts) |
| NEW DEVICE REQUEST UI | **READY (code)** | Desktop renderer shows a `NEW DEVICE REQUEST` card (name, platform, expiry) with REJECT/APPROVE buttons; decision is IPC → `decidePairing` → relay; audited |
| QR pairing | **READY (Phase 11)** | Desktop QR (relay URL + single-use code); code remains single-use, short-lived, no secrets in the QR |
| Authentication | **READY (tested)** | SHA-256-hashed device tokens, timing-safe compare, 401 on revocation, phone cannot decide pairings (403) — tested |
| Notifications | **READY (policy-tested)** | Policy/grouping/quiet hours from Phase 11 + NEW persisted per-category toggles (spec 11) via `setNotificationPreference`, wired IPC→renderer |
| Remote chat | **READY (Phase 11, E2E-tested)** | `CHAT_MESSAGE` → desktop runtime → `CHAT_RESULT` over real relay HTTP |
| Security alerts | **READY (tested)** | `NOTIFICATION_PUBLISH` → phone streams + push provider seam; alert history replay on reconnect |
| Approval | **READY (tested)** | Approvals remain desktop-owned; phone decisions routed into the existing ApprovalService; hold-to-approve UI; single-decision claims |
| Remote actions | **PARTIAL** | Read-only allowlist (system.info, security.scan, security.alerts, localmodel.status, status.summary) tested; approval-required remote actions flow exists but no destructive capability is implemented BY DESIGN (spec 66) |
| Audit logging | **READY** | Every pairing decision, remote command, approval decision, and permission change is recorded with device/user/action/result; no secrets recorded |
| Voice input | **READY (code) / UNTESTED on hardware** | APK `SpeechController` (user-initiated only, honest "couldn't hear" states) + companion MIC button (bridge or browser SpeechRecognition); cannot be verified without a device/emulator |
| Voice output | **READY (code) / UNTESTED on hardware** | APK TTS with working STOP + chat never failing when TTS fails (spec 35); same caveat |
| File/image transfer | **NOT IMPLEMENTED** this phase | Not scaffolded, not faked — listed as the known next step |
| Tests | **PASS** | Full suite 401/401 (41 files) after this phase; `npx tsc --noEmit` clean; desktop build green |

## Verification actually performed

- `npx vitest run` → **401/401 tests, 41 files** (includes 13 relay HTTP tests covering the two-stage pairing: approve, reject, replay refusal, phone-cannot-decide, token hashed at rest).
- `npx tsc --noEmit` → clean. `npm run desktop:build` → green (renderer bundle contains the pairing-request card).
- `byai mobile status` and `byai pair` executed live: honest output (`gradle wrapper: NOT GENERATED`, `android sdk: NOT CONFIGURED`, `apk: NOT BUILT`, pairing code `ANVS-72CH` minted via the user's running relay).
- Live relay on `127.0.0.1:8787` answered `/api/v1/health` with `{"ok":true,...}` (the user's own session; left untouched). BY HOMIE on `localhost:3000` answered HTTP 200 and was never touched.
- `mobile/android/scripts/make-icons.ps1` ran successfully: 5 launcher PNGs generated from `logo/ChatGPT Image Sep 25, 2026, 08_59_26 PM.png`.

## Known issues (real ones)

1. **APK NOT BUILT** — no Android toolchain on this PC (no SDK, no Gradle, no JDK 17). `byai mobile instructions` / `mobile/android/README.md` document the exact install; `npm run mobile:build` fails honestly until then.
2. **APK native sources are untested on hardware** (pairing poll, SpeechRecognizer, TTS bridge compile-ready but not exercised on an emulator/device).
3. The user's live relay (running from before this phase) serves the OLD pairing endpoint until restarted; the phone client handles both response shapes, so nothing breaks, but the desktop-confirmation step requires the relay restart to take effect.
4. Phone file/image upload is not implemented yet.

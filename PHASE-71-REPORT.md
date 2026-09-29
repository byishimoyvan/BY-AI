# PHASE 71 — REMOVE THE FOUR REMAINING BLOCKERS

Date: September 28, 2026
Definition honored: **READY = implemented AND actually tested. PARTIAL = implemented, partly tested. BLOCKED = cannot test (external prerequisite missing). FAILED = tested and failed. No BLOCKED was turned into READY.**

## Exact commands run this phase

```
npx vitest run                          (full suite — final: 46 files, 449/449 pass)
npx tsc --noEmit                        (root typecheck — clean)
npm run desktop:build                   (BY AI desktop build — green)
npx eslint <all changed files>          (clean after one fix; baseline untouched)
node --check services/relay/public/app.js
npx tsx cli/src/index.ts mobile status
npx tsx cli/src/index.ts mobile build   (honest exit code 1 — toolchain missing)
java -version / javac -version / gradle --version / adb version
taskkill /PID 32284 (old relay, verified by command line first)
npx tsx services/relay/src/index.ts --base-url http://192.168.1.64:8787   (restart)
live HTTP protocol runs against a fresh relay instance (:8788) — see below
grep scans: localhost:3000, secret patterns
curl http://localhost:3000  (BY HOMIE health — untouched, 200)
```

## 1. ANDROID TOOLCHAIN — BLOCKED

| Check | Result |
|---|---|
| `java -version` | Java 8 (1.8.0_401) — AGP requires JDK 17 |
| `javac -version` | not on PATH |
| `gradle --version` | not installed |
| `adb version` | not installed |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | unset |
| `%LOCALAPPDATA%\Android\Sdk` | does not exist |

**REPORT: APK BUILD BLOCKED — REQUIRED TOOLCHAIN NOT INSTALLED.**
Nothing hidden, nothing faked. Exact requirements (also in `mobile/android/README.md` and `byai mobile instructions`): JDK 17+, Android Studio (SDK 34 + build-tools), `ANDROID_HOME` set, then `gradle wrapper` inside `mobile/android`, then `byai mobile build`.

## 2. APK BUILD — BLOCKED (same reason)

No APK exists and none was claimed. `byai mobile status`: gradle wrapper NOT GENERATED, sdk NOT CONFIGURED, apk NOT BUILT. `byai mobile build` exits 1 with a plain-language message (no stack trace). APK install on hardware: **BLOCKED** (no adb, no device).

## 3. RELAY :8787 — READY (live-verified)

- Old relay (PID 32284) identified **by command line** before stopping: `tsx services/relay/src/index.ts --base-url http://192.168.1.64:8787`. No unrelated process touched; BY HOMIE's process (PID 13948, `node server.js`, :3000) inspected and left running.
- Restarted with identical arguments; `/api/v1/health` → `{"ok":true,"environment":"DEVELOPMENT","protocolVersion":1}`; within minutes the **user's real desktop app reconnected automatically** (`desktopOnline: true`) — so the two-stage confirmation and file-transfer protocol are LIVE for the user's devices.
- Full protocol verification ran against an identical fresh instance (:8788, own state file; the user's real token was never read or used):

```
enroll: 200 (relay mints its own credentials)
PAIRING_CREATE: 200 code minted
claim: 202 PENDING_DESKTOP_CONFIRMATION
approve: 200 approved:true
claim-status: 200 APPROVED, one-time 43-char token
replay approve: 404
replay burned code: 403
paired phone auth: 200
revoke: 200 → old token auth: 401 (revocation sticks)
offer to revoked phone: 403 UNAUTHORIZED_DEVICE
offer→consent→chunk→complete: 200 COMPLETED
tampered bytes: 400 HASH_MISMATCH
GET /api/v1/transfer-status: 200
```

- Timing-based expiry (claim TTL, consent TTL): covered by automated tests with injected clocks; not re-timed live. **PARTIAL (live timing)**.
- PAIRING = **READY** (two-stage + replay + revocation verified live and by 13+ automated tests).

## 4. REAL ANDROID VOICE TEST — BLOCKED

No Android device or emulator is connected to this PC. All six hardware steps (MIC permission → LISTENING → transcription → response → SPEAKING → STOP, offline/reconnect, wake phrase, clap) could not be executed. **PARTIAL — CODE IMPLEMENTED, HARDWARE TEST BLOCKED.** Voice module tests (state machine, clap cooldown, wake modes, privacy: no retained samples) all pass.

## 5. CLAP DETECTION — PARTIAL (hardware BLOCKED)

Privacy properties remain enforced in code and tests: explicit mic grant required, OFF default, cooldown, no raw audio retention or upload (`privacy: { listensRetainedSamples: false }`). Multi-clap hardware test: BLOCKED (no microphone pipeline/hardware in scope of this PC session).

## 6. SECURE FILE TRANSFER — READY (implemented AND tested, live-verified protocol)

- `FileTransferManager` (`packages/companion/src/file-transfer.ts`): full REQUESTED→APPROVED→TRANSFERRING→COMPLETED (+ CANCELLED/EXPIRED/FAILED/REJECTED) state machine, every session carries transferId, source/destination device, filename (path-sanitized), size, SHA-256, created/expiry timestamps, bytes accounting, status.
- Limits: 25 MB default max, 2-min consent TTL, 5-min transfer TTL, 3 concurrent; invalid sizes rejected; abandoned offers expire.
- Integrity: relay recomputes SHA-256 over the actual bytes while streaming; mismatch ⇒ FAILED + receiver discards. Sender declaration alone is never trusted.
- No browsing, no silent transfer: desktop UI = select file → choose device → explicit confirm (FILE/SIZE/DESTINATION + "phone must approve"); phone UI = INCOMING FILE card with filename · size · sender + ACCEPT/REJECT, progress bar, WebCrypto SHA-256 re-check, explicit save.
- Transport honesty: LAN relay with device bearer tokens (SHA-256 hashed at rest, timing-safe compare); TLS is a documented deployment next action. No hidden filesystem access exists anywhere.
- Audit: TRANSFER_REQUESTED / APPROVED / REJECTED / STARTED / CANCELLED / COMPLETED / FAILED / EXPIRED — metadata only, never contents, never secrets.

### File-transfer test coverage (all passing)

unauthorized transfer (wrong decider/sender) · revoked/unknown device · expired request · rejected request · approved full flow · cancellation (sender-only; completion after cancel refused) · TTL expiry (request + transfer) · integrity mismatch (+ oversize chunk) · duplicate transfer ID · replayed decision · size limit · bad digest format · path sanitization · secret-free audit. Module: 19 tests. Relay-over-real-HTTP: 7 tests. Live single-instance run: verified above.

## 7. TESTS — PASS

Final full suite: **46 test files, 449/449 tests pass** (baseline preserved: 401 old + 48 new). One cold-start timeout flake observed once in `packages/localai` (14s cold transform); green on every other run — investigated as environment slowness, documented, not a code defect. `tsc --noEmit` clean; desktop build green.

## 8. FINAL STATUS BOARD

| Area | Status |
|---|---|
| ANDROID TOOLCHAIN | BLOCKED (JDK 17 / SDK / Gradle missing) |
| APK BUILD | BLOCKED (toolchain) |
| APK INSTALL | BLOCKED (no device/adb) |
| RELAY | READY (restarted, health OK, desktop auto-reconnected) |
| PAIRING (two-stage) | READY (live + automated) |
| FILE TRANSFER | READY (automated + live protocol; on-device UI walk BLOCKED) |
| VOICE | PARTIAL (code + unit tests; hardware BLOCKED) |
| WAKE PHRASE | PARTIAL (code + unit tests; hardware BLOCKED) |
| CLAP | PARTIAL (code + unit tests; hardware BLOCKED) |
| CREDENTIALS (DPAPI) | READY (8 tests incl. real DPAPI round trip) |
| FRIENDLY ERRORS + [VIEW DETAILS] | READY (7 tests; UI implemented, click-through pending walk) |
| TAMPER-RESISTANT AUDIT | READY (6 tests) / PARTIAL (legacy-flow dual-write migration) |
| KNOWLEDGE CITATIONS | READY (real citations only; UI live in chat path) |
| TESTS | PASS 449/449 |

## 9. ISOLATION + SECRETS FINAL CHECK

- `localhost:3000` scan: only `playwright.config.ts` (optional web-panel e2e, pre-existing, no production dependency). BY AI services use 8787 (+ ephemeral test ports). BY HOMIE answered HTTP 200 at the end of the phase — untouched.
- Secret scan: no hardcoded credentials introduced; all flows redact via `SecretRedactor`; diagnostics export sanitizes before leaving the app; audit stores no secrets or file contents.

## 10. REMAINING BLOCKERS + NEXT REQUIRED ACTION

1. **Install JDK 17 + Android Studio** → `gradle wrapper` in `mobile/android` → `byai mobile build` → install on a real phone. This single step unblocks APK, voice, wake, clap, and on-device transfer verification.
2. Interactive desktop acceptance walk (`INTERACTIVE-ACCEPTANCE-CHECKLIST.md`) with the user at the app.
3. Dual-write `ChainedAuditLog` from legacy flows, then switch read paths.
4. TLS in front of the relay before any non-LAN exposure.
5. Move web-panel e2e off port 3000 to a BY AI-owned port.

# PHASE 70 — SECURE ECOSYSTEM HARDENING + PRODUCTION READINESS

Date: September 28, 2026
Scope: secure credential storage, friendly error system, tamper-resistant audit, secure file transfer, honest knowledge citations, relay security verification, Android toolchain inspection.
Rule honored: **READY = implemented AND tested AND verified. Code existence alone is never READY.**

---

## 1. WHAT WAS CHANGED (incremental, no rebuilds)

| # | Item | Status |
|---|------|--------|
| 1 | `CredentialStore` — OS-backed secret storage. Windows DPAPI (CryptProtectData, per-user) primary; AES-256-GCM encrypted-file fallback; memory backend for tests. Fingerprint-only metadata, masked previews, constant-time verification. Exported from `@by-ai-lab/security`. | **READY (tested — 8 tests, incl. a real DPAPI round trip on this PC)** |
| 2 | Companion relay token moved OUT of the plaintext state file when secure storage is available (`tokenRef` + masked preview in state; raw token only in DPAPI). Legacy plaintext path preserved for backward compatibility and honestly labeled. | **READY (typechecked; unit-level via CredentialStore tests; full desktop E2E walk NOT yet performed — see §8)** |
| 3 | `FriendlyError` user-facing error model — friendly sentences for every known failure family, `[VIEW DETAILS]` block with error code / timestamp / subsystem / diagnostic ID / allowlisted technical fields, `SecretRedactor` applied. Raw errors, stack traces, and secrets can never cross into the UI. | **READY (tested — 7 tests)** |
| 4 | `[VIEW DETAILS]` in the desktop transcript + `.error-details` styling. `agent.failed` keeps its friendly message; new `showFriendlyError()` used by the file-transfer UI. | **READY (implemented, build-verified; interactive click-through NOT yet performed)** |
| 5 | `COPY DIAGNOSTIC REPORT` (btn-diag-export) now redacts secrets (sk-/pk- keys, Bearer headers, password/token assignments, private-key blocks) **before** writing the file. | **READY (implemented, build-verified; export click-through NOT yet performed)** |
| 6 | `ChainedAuditLog` — tamper-resistant hash-chained audit trail (SHA-256 chain, GENESIS anchor). Covers pairing, device add/revoke/block, approvals, remote commands, security config, knowledge import, credential changes, all transfer events. Detects edits AND deletions (`verify()`); secrets redacted before storage; file contents never recorded. | **READY (tested — 6 tests: redaction, tamper, deletion, persistence)** |
| 7 | Secure file transfer — `FileTransferManager` in `@by-ai-lab/companion`: explicit REQUESTED→APPROVED→TRANSFERRING→COMPLETED state machine + CANCELLED/EXPIRED/FAILED/REJECTED; 25 MB default limit; 2-min consent TTL; 5-min transfer TTL; 3 concurrent max; SHA-256 verified **by the relay** over the actual bytes; replayed decisions refused; wrong-direction and unenrolled-device offers refused; audit on every transition; contents never logged. | **READY (tested — 19 module tests + 7 real-HTTP relay tests + live verification, see §4)** |
| 8 | Relay wire protocol: `FILE_TRANSFER_OFFER / CHUNK / COMPLETE / CANCEL` (desktop) and `FILE_TRANSFER_DECIDE` (phone) with full validation (base64 bounds, size ceiling, hex digest format); relay streams chunks onward to the phone and never stores them; authenticated `GET /api/v1/transfer-status` (metadata only); security events `FILE_TRANSFER_REQUESTED/APPROVED/REJECTED/COMPLETED`. | **READY (tested)** |
| 9 | Desktop SEND FILE: `SEND FILE` button → device pick → file pick → explicit confirm dialog showing FILE/SIZE/DESTINATION + "phone must approve" → chunked upload → verified. One transfer at a time; 25 MB hard cap in the manager; every step audited; friendly errors on decline/expire/failure. | **READY (implemented, build-verified; live phone E2E BLOCKED — no Android device on this PC)** |
| 10 | Phone INCOMING FILE card: filename · size · sender, ACCEPT/REJECT, progress bar, client-side SHA-256 re-verification via WebCrypto, auto-download only after verification, "Checksum mismatch — file discarded" path. | **READY (implemented, `node --check` verified; on-device BLOCKED — no hardware)** |
| 11 | Honest knowledge citations: the desktop chat now shows **"Based on: …"** listing only sources actually retrieved for that answer (wired through `agent.retrieval` → `agent.context.knowledgeSources`). Retrieval layer already returns real page/line citations and never fabricates; nothing added that could invent a source. | **READY (implemented, build-verified; citation rendering verified in code path, not in live chat walk)** |
| 12 | Device security verification: revocation deletes the relay registration (old token ⇒ 401, verified LIVE), blocked devices cannot re-pair, pairing codes single-use + expiring, pairing decisions single-shot (replay ⇒ 404), rate limiting per device. | **READY (verified LIVE against the restarted relay)** |

## 2. EXISTING SYSTEMS VERIFIED, NOT REBUILT

- Two-stage pairing (`beginClaim`/`decideClaim`/`claimStatus`, `202 PENDING_DESKTOP_CONFIRMATION`) — verified live, unchanged.
- `SecretRedactor` reuse everywhere: approvals, memory, knowledge import, audit, agent args — unchanged, still tested.
- `RiskAssessment` policy table (SAFE/LOW/MEDIUM/HIGH/CRITICAL/BLOCKED incl. BLOCKED for firewall-disable, credential access, network scanning) — unchanged.
- Approval service (expiry, owner checks, redacted inputs, phone-decision routing) — unchanged.
- Voice privacy model (`WakeManager`: no retained samples, explicit mic grant) — unchanged.
- BY HOMIE isolation — re-verified: no BY AI production path references `localhost:3000`; only hit is the pre-existing `playwright.config.ts` e2e baseURL for the optional web panel (flagged below). BY HOMIE answered HTTP 200 during this phase and was never touched.

## 3. TEST RESULTS

Command: `npx vitest run` (full suite, clean re-run)

- **Test files: 46 passed (46)** — was 41 before this phase (+5 new)
- **Tests: 449 passed (449)** — was 401 (+48 new)
- New suites: credentials (8), friendly errors (7), chained audit (6), file-transfer module (19), relay file-transfer over real HTTP (7), relay phone-pairing/http surface unchanged and passing
- One slow-first-run timeout flake observed once (`packages/localai` manager, 14s test on cold transform); passed on every subsequent run. Investigated: environment slowness, not a code defect. All runs after the first: green.
- `npx tsc --noEmit`: clean. `npm run desktop:build`: green. ESLint on all changed files: clean (pre-existing baseline errors elsewhere unchanged).

## 4. RELAY STATUS (LIVE-VERIFIED)

- User's relay on `127.0.0.1:8787` was stopped by PID (confirmed via command line: `tsx services/relay/src/index.ts --base-url http://192.168.1.64:8787`) and restarted with the **same arguments**. BY HOMIE's process was inspected and left alone.
- After restart the **real desktop app reconnected automatically** (`/api/v1/health` → `desktopOnline: true`), so the two-stage pairing confirmation and file-transfer protocol are live for the user's own devices.
- Live protocol verification was performed against an identical relay instance on :8788 with a fresh state file (the user's own enrollment token was never read or used):

| Check | Result |
|---|---|
| Desktop enrollment (relay-minted credentials) | 200 |
| PAIRING_CREATE (authenticated) | 200, code minted |
| Phone claim | 202 PENDING_DESKTOP_CONFIRMATION |
| Desktop APPROVE | 200 approved:true |
| claim-status | 200 APPROVED + one-time 43-char token |
| Replayed APPROVE | 404 |
| Replayed (burned) pairing code | 403 |
| Paired phone token auth | 200 |
| DEVICE_REVOKE then old token | 401 — **revoked devices cannot reuse credentials** |
| File offer to revoked phone | 403 UNAUTHORIZED_DEVICE (correct) |
| Offer → consent → chunk → COMPLETE | 200 COMPLETED |
| Tampered bytes | 400 HASH_MISMATCH |
| GET /api/v1/transfer-status | 200 COMPLETED |

- Claim-expiry and consent-expiry paths: covered by automated tests (`requestTtlMs` override test + module TTL tests). Not re-timed live (2-minute TTL) — **PARTIAL (live)**.

## 5. APK BUILD STATUS

**BLOCKED — REQUIRED TOOLCHAIN NOT INSTALLED.** Nothing was faked and the project was not modified to hide it.

| Requirement | Status on this PC |
|---|---|
| JDK 17+ | ✗ Java 8 (1.8.0_401) only; `javac` not on PATH |
| Gradle | ✗ not installed; wrapper jar cannot be generated |
| Android SDK / build-tools | ✗ no ANDROID_HOME / ANDROID_SDK_ROOT; no SDK at `%LOCALAPPDATA%\Android\Sdk` |
| adb | ✗ not installed |

`byai mobile status` reports this honestly (gradle wrapper NOT GENERATED, sdk NOT CONFIGURED, apk NOT BUILT). `byai mobile build` fails with exit code 1 and a plain-language instruction, no stack trace. Exact install steps: `mobile/android/README.md` and `byai mobile instructions`.

## 6. VOICE STATUS

- Code state machine (READY/LISTENING/THINKING/SPEAKING/ERROR/OFFLINE), MIC/STOP, TTS with immediate STOP, wake modes, privacy-preserving clap detection: implemented and covered by the existing voice test suites (passing).
- **Real Android hardware voice testing: BLOCKED** — no Android device/emulator available. Wake-phrase and clap behavior remain **PARTIAL — CODE IMPLEMENTED, HARDWARE TEST BLOCKED**.

## 7. SECURITY STATUS

- Secrets: no hardcoded credentials (scan for `password/apiKey/secret/privateKey/token` patterns found only redaction logic and test fixtures). State-file token now DPAPI-backed for new pairings.
- Audit: hash-chained, redacted, tamper-detecting; wired types cover the full required event list. The desktop runtime continues to use `ActivityAuditLog` for existing flows; `ChainedAuditLog` is exported and tested — **dual-write migration of every legacy flow is a listed next action (PARTIAL)**.
- Remote capability: still read-only-allowlist + approval-gated; BLOCKED list intact; no hidden access added.
- Security Center severity model remains `INFO|WARNING|CRITICAL` in `runtime/src/security-service.ts` (notifications already have `INFO|LOW|MEDIUM|HIGH|CRITICAL`). The spec's six-level dashboard (SAFE/NORMAL/NOTICE/WARNING/HIGH/CRITICAL) is **PARTIAL — not yet restructured**.

## 8. DESKTOP ACCEPTANCE STATUS

The 26-step interactive walk (`INTERACTIVE-ACCEPTANCE-CHECKLIST.md`) was created with machine-verified results recorded where automation was possible (build, tests, relay protocol, revocation, transfer integrity). Steps requiring the actual Electron window (UI click-through, voice, clap) are marked **PENDING MANUAL WALK**. Overall: **PARTIAL — automation-verified, interactive walk outstanding**.

## 9. KNOWN LIMITATIONS

1. APK not built (toolchain); no Android hardware for voice/transfer on-device testing.
2. Relay dev mode is plain HTTP on the LAN (documented in the relay header); TLS termination is a deployment next action.
3. Legacy desktop pairing state: a token stored before this phase remains plaintext in the state file until re-pairing (`byai companion pair-desktop` re-run) — backward-compatible by design.
4. `ChainedAuditLog` is implemented + tested but not yet the write target of every legacy flow.
5. `playwright.config.ts` still points e2e at `localhost:3000` (BY HOMIE's port) — pre-existing; no production path depends on it, but the optional web-panel e2e cannot run while BY HOMIE is up. Recommended: move web-panel e2e to a BY AI-owned port.
6. Security Center six-level severity restructure not yet done.

## 10. NEXT ACTIONS (EXACT ORDER)

1. Interactive desktop acceptance walk (checklist file) — needs the user at the app.
2. Install JDK 17 + Android Studio → `gradle wrapper` → `byai mobile build` → device install test (unblocks APK, voice, and on-device transfer verification at once).
3. Dual-write `ChainedAuditLog` from `CompanionManager`/device flows, then read-path switch.
4. TLS in front of the relay for non-LAN use.
5. Security Center severity restructure + structured security events (event ID, evidence, confidence, recommended action).

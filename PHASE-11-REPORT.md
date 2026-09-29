# Phase 11 Report — BY AI Mobile Companion + Secure Relay + Remote Control + UI

Status: **IMPLEMENTED & TESTED where stated** — the mobile companion, the secure
relay, pairing, notifications, remote read-only commands, approvals and
revocation are real, wired end to end, and covered by automated tests including
a live relay over real HTTP. Real background **push** and a **physical Android
device test** were NOT performed and are reported honestly as NOT CONFIGURED /
NOT TESTED — never as READY. Nothing in the existing BY AI was removed; the
terminal, general AI, Ollama, voice, wake, security, knowledge and approval
systems are untouched and still pass the full suite (373/373).

---

## 1. What was built

| Piece | Where | Notes |
|---|---|---|
| `@by-ai-lab/companion` | `packages/companion` | Wire protocol v1 (18 message types, strict validation, version pinning), single-use expiring pairing codes (crypto-random, SHA-256-hashed, timing-safe), notification policy/grouping/retention, push provider abstraction with an honest Noop default |
| BY AI Relay | `services/relay` | Zero-dependency Node HTTP + SSE. Authenticates devices (tokens hashed at rest), rate-limits, validates every message, tracks online/offline, stores bounded notification history, serves the mobile app. NEVER executes anything |
| Mobile companion | `services/relay/public` | A real phone client (not a desktop mock-up): pairing screen, home with live PC status, chat to the ONE BY AI agent, security center, devices, notifications, settings, bottom navigation, hold-to-approve sheet. Served by the relay at `/` |
| Desktop CompanionManager | `runtime/src/companion` | ONE outbound connection to the relay (no open ports), pairing, notification dispatch with policy+grouping, remote read-only command allowlist, phone approval decisions routed into the existing ApprovalService, audit on every action |
| Desktop UI | `apps/desktop` | Companion panel with QR pairing (real `qrcode` SVG), Notification Center drawer with severity badges, live events from the main process |
| CLI | `cli/src/commands/companion.ts` | `byai companion status\|pair-desktop\|connect\|disconnect\|devices\|revoke\|test-pairing` |
| Doctor | `runtime/src/doctor.ts` | Companion relay / paired phones / push / remote-commands checks — all honest |
| Config | `.env.example`, `npm run relay:dev` | Relay port/state/base-url/env/push variables, documented |

## 2. Security architecture (verified by tests)

- **Desktop and phone both connect OUTBOUND to the relay** — the PC never opens
  a public port, needs no port forwarding, UPnP, or public IP.
- Pairing codes: cryptographically random (`crypto.randomInt`), formatted
  `ABCD-1234`, single-use (consumed before any registration), 10-minute TTL,
  stored only as SHA-256 hashes; device tokens are shown once and hashed at
  rest; comparisons are timing-safe.
- Every message is protocol-validated (`v:1` pinned; unknown types rejected);
  oversized or malformed input is rejected, never executed.
- The relay executes nothing. Commands are delivered to the desktop, which
  checks phone permissions (default READ-ONLY), enforces an explicit read-only
  allowlist (`system.info`, `security.scan`, `security.alerts`,
  `localmodel.status`, `status.summary`), and audits every request with
  redaction. Sensitive actions still require the existing approval flow.
- Stream tickets are single-use, 60-second, device-bound — tokens never appear
  in URLs or logs (verified: replayed ticket → HTTP 403).
- Revocation is immediate and permanent (verified: revoked phone → HTTP 401).
- Production relay requires an enrollment secret; development refuses port
  3000 by code (`parseArgs` throws).

## 3. Verification actually performed

- `npx vitest run` → **39 files / 373 tests passed** (31 new: 18 companion
  unit, 11 relay HTTP integration, 1 end-to-end manager↔relay, + desktop/
  runtime suites unchanged and green).
- New relay tests run a **real HTTP server**: pairing claim (single-use
  verified by replay), unauthenticated rejection, protocol rejection, offline
  command queueing (QUEUED), unpaired-target rejection, notification sync,
  stale-command expiry, revocation, and the real SSE `WELCOME` handshake.
- `runtime/src/companion/companion-e2e.test.ts` boots the relay and a real
  `CompanionManager` over HTTP: desktop enrollment → CONNECTED, wrong token →
  honest AUTHENTICATION_ERROR, phone pairing → registered, revocation → 401.
- **Live smoke test** on port 8799 (isolated, stopped afterwards): `/api/v1/health`
  answered `{ok:true, environment:"DEVELOPMENT"}`, the mobile app HTML was
  served, and desktop enrollment returned credentials.
- `npm run build`, `npm run desktop:build`, `npx tsc --noEmit` → green.
- `npm run lint` → 10 pre-existing errors in unrelated files (baseline
  restored; no new lint errors introduced).
- **BY HOMIE :3000 verified UNTOUCHED during the live test** — it answered
  HTTP 200 from its own process (pid 13948) while the relay ran on 8799.

## 4. Honest status board

```
========================================
BY AI MOBILE + REMOTE CONTROL REPORT
========================================
Desktop:                     READY
General AI:                  READY   (carried over, unchanged)
Ollama:                      READY   (carried over; user's own runtime untouched)
Voice:                       READY   (carried over)
Wake:                        READY   (carried over; physically verified Phase 10)
Security:                    READY   (carried over)
Mobile:                      READY   (real companion client served by the relay;
                                      native Android/Expo wrapper NOT BUILT)
Relay:                       READY (DEVELOPMENT) / production TLS NOT CONFIGURED
Push Notifications:          NOT CONFIGURED (Noop provider reports honestly; FCM
                                      needs credentials + real device)
Device Pairing:              READY (tested incl. single-use + expiry + hashing)
Remote Read-only Commands:   READY (allowlist + tests; real-phone E2E NOT TESTED)
Remote Approval:             READY (wired into existing ApprovalService; phone UI
                                      built; real-phone E2E NOT TESTED)
Device Revocation:           READY (tested: immediate 401 after revoke)
Notification Center:         READY (desktop drawer + phone screen, grouping live)
Desktop Redesign:            READY (dark/gold system extended: QR pairing panel,
                                      notification center, severity colors)
Mobile Design:               READY (phone-native layout, bottom nav, hold-to-approve)
BY HOMIE :3000:              UNTOUCHED (verified live during the relay smoke test)
Tests:                       39 files / 373 passed; typecheck + builds green
Real Phone Test:             NOT TESTED (needs your Android device on the LAN)
Known Issues:                see §5
========================================
```

## 5. Known issues / honest gaps

1. **Real phone test not performed.** The companion is a real client and the
   relay is live, but nothing was verified ON an actual Android handset. Until
   then, remote chat/approvals are tested at the protocol level, not on-device.
2. **Background push is NOT CONFIGURED.** Without a configured provider the
   phone receives notifications only while its app is open (SSE) or via
   notification-history sync. FCM requires real credentials — deliberately not
   faked (spec 141).
3. **Development relay is plain HTTP** on the LAN. Production must terminate
   TLS in front of it (reverse proxy); BY AI invents no cryptography.
4. **One desktop per relay**: enrollment refuses a second desktop until the
   first is revoked (by design; multiple-PC routing is future work).
5. **Lint baseline**: 10 pre-existing `no-unused-vars` errors in unrelated
   files (`apps/web/security/page.tsx`, `cli/shell.ts`,
   `packages/knowledge/extract.ts`, `packages/voice/wake-service.ts`,
   `runtime/runtime.ts` ×3) — untouched by this phase.

## 6. How to use it

```bash
# 1) Start the relay (port 8787 by default — never 3000)
npm run relay:dev

# 2) Enroll this desktop with the relay
npm run byai -- companion pair-desktop http://127.0.0.1:8787

# 3) Pair a phone: open the phone browser at http://<pc-ip>:8787/
#    (or create a code from the desktop: Settings → COMPANION → PAIR NEW PHONE)

# 4) Connect the desktop and send a read-only command from the phone
npm run byai -- companion connect
```

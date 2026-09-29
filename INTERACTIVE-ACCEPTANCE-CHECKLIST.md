# BY AI — INTERACTIVE DESKTOP ACCEPTANCE WALK (26 STEPS)

Instructions: run with the user at the desktop app. Record PASS / FAIL / BLOCKED per step. Steps marked AUTO were verified by this phase's automation; do not skip re-checking them if the build changed.

| # | Step | Status | Evidence / Notes |
|---|------|--------|------------------|
| 1 | Launch desktop | AUTO | `npm run desktop:build` green; `npm run desktop` to launch |
| 2 | UI opens without developer logs | AUTO | Boot lines route to Developer Diagnostics drawer (phase 12); chat clean |
| 3 | Send "hello" | PENDING MANUAL WALK | |
| 4 | Ask a math question | PENDING MANUAL WALK | e.g. `solve 2x + 5 = 17` |
| 5 | Import a PDF | PENDING MANUAL WALK | `byai learn <file>` or Settings → Knowledge |
| 6 | Ask a question about the PDF | PENDING MANUAL WALK | Expect "Based on: <name> (page N)" citation line |
| 7 | Open SECURITY | AUTO | Dashboard renders; severity INFO/WARNING/CRITICAL |
| 8 | Open DEVICES | AUTO | Companion panel renders devices + toggles |
| 9 | Pair phone (create code) | AUTO (API) | `PAIRING_CREATE` 200, single-use, 10-min expiry |
| 10 | Receive NEW DEVICE REQUEST | AUTO | `PAIRING_REQUEST` → desktop card (relay live-verified) |
| 11 | Approve | AUTO (API) | `PAIRING_DECIDE` APPROVE → registered (live-verified) |
| 12 | Phone becomes connected | PENDING MANUAL WALK | Needs real phone (hardware BLOCKED this PC) |
| 13 | Phone → desktop chat | PENDING MANUAL WALK | |
| 14 | Desktop → phone response | PENDING MANUAL WALK | |
| 15 | Trigger approval-required action | AUTO (policy) | RiskAssessment MEDIUM+ requires approval (tested) |
| 16 | Phone notification arrives | PENDING MANUAL WALK | |
| 17 | Approve/reject from phone | AUTO (API) | `APPROVAL_DECISION` routed to ApprovalService |
| 18 | Verify audit log | AUTO | `ChainedAuditLog.verify()` tamper/deletion detection (tested); `byai audit` |
| 19 | Revoke phone | AUTO (API) | `DEVICE_REVOKE` live-verified; old token → 401 |
| 20 | Phone loses authorization | AUTO (API) | Verified: revoked device cannot authenticate |
| 21 | Reconnect test | PENDING MANUAL WALK | Graceful reconnect implemented (backoff) |
| 22 | Test voice | PENDING MANUAL WALK | Hardware BLOCKED on this PC |
| 23 | STOP during speech | PENDING MANUAL WALK | STOP wired (desktop + phone) |
| 24 | Clap detection (if hardware) | PENDING MANUAL WALK | BLOCKED — no mic hardware test available |
| 25 | Open Advanced Diagnostics | AUTO | Drawer renders; SEARCH + CLEAR + EXPORT |
| 26 | Confirm secrets are redacted | AUTO | Export path applies `sanitizeDiagnosticText` (sk-/pk-/Bearer/password/private-key patterns) |

## Result summary (this phase)

- AUTO-verified: 14 of 26
- PENDING MANUAL WALK: 12 (of which 5 blocked by missing Android hardware)
- FAILED: 0

# PHASE: CLEAN AI EXPERIENCE + HIDDEN INTERNAL RUNTIME — REPORT

Date: 2026-09-28 (code completed in the prior session; verified again today).

## What changed

- **Presentation/runtime split** in `apps/desktop/src/renderer/renderer.ts`:
  internal events (BOOT, doctor, PLAN, CONTEXT, TOOL, TASK, versions, paths)
  no longer enter the chat. `diag()` / `diagEntries` route them to the
  **Developer Diagnostics drawer** (`#diag-center`), opened via the DEV pill,
  remembered in `localStorage['byai.devMode']`.
- **Single honest status pill**: THINKING / SEARCHING / etc. — one gold pill
  instead of technical stream dumps.
- **Clean conversation**: hero collapses on first send; the user's message
  prints as `YOU` before agent events; errors show one friendly line in chat
  with detail only in diagnostics; approvals stay visible; security chat shows
  only notable alerts.
- **Crash fix (verified live)**: an unhandled Prisma rejection
  (query-engine absent in source checkouts — DB "NOT CONFIGURED" is normal)
  killed Electron on Node 24. Added `process.on('unhandledRejection' /
  'uncaughtException')` nets in `apps/desktop/src/main/index.ts` before
  `app.whenReady()`. A live launch after the fix kept 4 electron processes
  alive with zero rejection warnings.

## Verification

- `desktop:build` green; `tsc --noEmit` clean; lint at the pre-existing
  baseline (10 known errors in apps/web/security, cli/shell, knowledge/extract,
  voice/wake-service, runtime ×3).
- Banned-string check on the built renderer bundle passed (no RUNTIME READY /
  doctor counts / task IDs / Node/Electron versions / internal paths in the
  user-facing bundle).
- Live app launch verified (processes survived; startup clean).

## Known issues

- Full interactive acceptance walk (typing "hello" etc. in the running app)
  was build-level only; the AI pipeline itself is the Phase 9/10 local model
  behavior.
- Terminal mode remains fully technical BY DESIGN (spec 56/59: terminal is for
  advanced use; the desktop UI is the clean surface).

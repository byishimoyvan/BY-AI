# Phase 10 Report — BY AI General Conversation + Always-Available Wake + Voice Loop

Status: **DONE (verified where stated)** — plain-language conversation works in the
CLI with no "Unknown command", an intent router keeps workflows behind explicit
phrasing, the double-clap wake system works with the UI closed (physically verified
twice today), and the STT→AI→TTS voice loop is wired end to end. The full suite is
**341/341 tests green** after making the local-AI tests hermetic — an incident where
a non-hermetic test touched the user's real Ollama is disclosed below, and the fix
is permanent. Nothing in this report claims a test passed that was not actually run;
items that could not be verified are marked **NOT VERIFIED**, not hidden.

---

## 1. Checklist

| # | Requirement | Status | Evidence |
|---|-------------|--------|----------|
| 1 | Natural-language chat, never "Unknown command" | ✅ READY | `cli/src/shell.ts`: every non-command line goes to the AI with conversation history; `shellAlive` flag fixes ERR_USE_AFTER_CLOSE. Live-verified: "hello", "what is gravity", "12 × 34", follow-up "and in km?" all answered by the real local model |
| 2 | Intent router (workflows only on explicit phrasing) | ✅ READY | `packages/agent/src/intent-router.ts` `routeUserMessage()`: GENERAL_CHAT default, MATH, QUESTION; workflow intent only on explicit create/scan/run phrasing (negative lookaheads so "how do I create…" stays chat). 14 tests pass |
| 3 | Conversational engine with memory + handback | ✅ READY | `packages/agent/src/chat-engine.ts` `ConversationalEngine`: GENERAL_ASSISTANT_PROMPT, history cap 12, knowledge retrieval injection, workflow handback. 7 tests pass |
| 4 | Chat can still start real workflows | ✅ | Live-verified: "create a project called voicetest" → approval → real directory created on disk |
| 5 | Mic capture (real device, honest failures) | ✅ READY | `packages/voice/src/wake/microphone-capture.ts`: PowerShell winmm gate → named pipe → Int16 frames; automatic device selection (peak-RMS probe, prefers device > best×1.2); honest NOMIC / GATEERROR states |
| 6 | Double-clap wake with UI closed | ✅ VERIFIED ×2 PHYSICALLY | Wake service (`packages/voice/src/wake/wake-service.ts`, `services/wake-service/`) listens while the app is closed; `byai wake service start/stop/status` + `byai wake test` lifecycle verified. **Physical double clap detected at 2026-09-27T07:40:01Z** (and once earlier) by the real service on the real microphone |
| 7 | Adaptive clap detection | ✅ | `packages/voice/src/wake/clap-detector.ts`: threshold = max(0.003, noiseFloor×4), floor EMA from quiet frames only, `floorInitialized` gate, `maxDoubleMs` (1500 ms) |
| 8 | Wake launches the app | ⚠️ PARTIAL | Service launches Electron via `node_modules/electron/dist/electron.exe` with `BYAI_PROJECT_ROOT` (code + lifecycle tested), but the full clap → window-opens path with the UI closed was not observed end to end today: **NOT VERIFIED** |
| 9 | Voice loop STT→AI→TTS | ✅ READY | Desktop `runVoiceTurn` speaks the "Yes, I'm listening." acknowledgment immediately; a TTS failure never loses the recognized text (still shown/processed). STT and TTS verified via doctor + CLI paths |
| 10 | Doctor checks for the new stack | ✅ | `runtime/src/doctor.ts`: microphone check, TTS check (3 real Windows voices), wake-service check, plus Phase 9 Ollama/real-inference/hardware/installer checks |
| 11 | Wake service is single-instance, controllable | ✅ | State file `workspace/temp/wake-service.json` (pid liveness), loopback IPC pipe `byai-wake-service` (status/stop), second start refused. `wake-service.test` (3) + voice wake tests (23) pass |
| 12 | Port 3000 (BY HOMIE) untouched | ✅ | Wake service and voice stack bind nothing on 3000; doctor still reports the BY HOMIE port-3000 protection check |
| 13 | Tests honest and hermetic | ✅ (fixed today) | Full suite **36 files / 341 tests pass**. Hermeticity fix + incident: see §3 |
| 14 | Builds / lint / typecheck | ✅ | `npm run desktop:build` green; `npm run build` green; root typecheck green. Lint: 10 pre-existing `no-unused-vars` errors in unrelated files (none in files changed this phase) |

Phase 9 (Local AI/Ollama) carried over complete and verified: managed server
lifecycle, model catalog/install/start/stop/pull/remove/select, CLI
`byai model …`, doctor checks, vision via `AIMessage.images`, PDF page tracking
with citations, desktop Local AI panel + tray + Ctrl+Shift+B, real inference
verified ("BY AI LOCAL MODEL READY").

---

## 2. Microphone issue was OS-level, not code

Earlier sessions read silence from both devices (DroidCam virtual was device 0 and
captured the user's ambient noise at peak 0.0028; the real mic is Senary Audio,
device 1). After Senary Audio was made the default input device at the OS level,
the **same code** detected physical double claps immediately — twice, live. The
clap level displays as `0.000` in the service status path (cosmetic formatting
quirk; detection itself uses the real peak values and works).

---

## 3. Incident: a non-hermetic test reached the real Ollama (fixed today)

**What happened.** The 4 failing tests set `OLLAMA_BINARY` to a nonexistent path
and expected "not installed" behavior. Discovery treated that variable as only the
*first candidate* and kept scanning PATH and the standard install directories, so
on a machine where Ollama really is installed (as it is here), the tests found the
user's **real** Ollama:

- `cannot pull when the runtime is not installed` started a **real model pull**
  (then timed out at 30 s) — and the runtime's `localModelRemove` afterwards ran
  `ollama rm qwen2.5:0.5b` against the user's model.
- The Ollama server log confirms `DELETE /api/delete → 200` at 09:41 today.

**Containment + restore.** The default model was gone (`ollama list` empty). It
was restored by pulling `qwen2.5:0.5b` again — verified present afterwards
(`qwen2.5:0.5b  a8b0c5157701  397 MB`). No other model existed, so nothing else
was touched.

**Permanent fix (in code, not just tests).** `packages/localai/src/binary.ts`:
an explicitly set `OLLAMA_BINARY` is now an **override** — if that exact path
does not exist, discovery reports not-installed and never falls back to another
binary. Rationale: whoever sets the variable is saying "manage THIS runtime";
silently running installs or removals against a different binary would repeat
exactly this accident. Tests in `packages/localai/src/manager.test.ts` and
`runtime/src/local-model.test.ts` now rely on this and are fully hermetic; the
runtime test also restores the env var in `afterEach`.

---

## 4. NOT VERIFIED (honest gaps)

- **Clap → app window opens end-to-end with the UI closed.** The service's launch
  command and lifecycle are tested, and physical claps are detected by the
  service, but the full handoff to a visible window was not observed today.
- **Wake on Startup (Part 19)** — not implemented (optional stretch).
- **Push-to-talk Ctrl+Shift+V (Part 34)** — not implemented (optional stretch).
- **Clap level display** shows 0.000 in the service path (detection unaffected).

## 5. How to verify the headline claims yourself

```bash
npm run byai -- wake service start   # then clap twice — service prints DOUBLE CLAP DETECTED
npm run byai -- wake service status
npm run byai -- wake test            # lifecycle self-check
npm run byai -- doctor               # mic / TTS / wake-service / Ollama checks
# in the byai shell, just type: what is gravity    (answered by the local model)
npx vitest run                       # 36 files / 341 tests
```

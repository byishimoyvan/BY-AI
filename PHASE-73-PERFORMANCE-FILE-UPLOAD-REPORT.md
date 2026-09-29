# PHASE 73 — Fast File Attachments (Performance Report)

Status: **COMPLETE**
Date: 2026-09-28
Machine: Windows 11, Node v24.21.0, tsx harness (same machine as the Phase 72 report)

## 1. Goal

Give BY AI's desktop chat a real file-attachment path: pick or drop files, store them **locally under the app's own workspace**, show preview chips, and hand the model a file reference — without the old 512 KB text-only paste fallback and with real security controls. The work is split across a new shared package (`@by-ai-lab/attachments`) and the desktop app (main/preload/renderer).

## 2. What was built

### 2.1 `@by-ai-lab/attachments` (new shared package, strictly typed)
- `src/types.ts` — `AttachmentKind`, `AttachmentFile`, `AttachmentSaveOptions`, `AttachmentPreview`, `AttachmentManagerOptions`.
- `src/validate.ts`
  - Allowed-types table: extension → mime/kind; `FORBIDDEN_EXTENSIONS` (exe, dll, com, bat, cmd, msi, msp, ms1, scr, ps1, psm1, vbs, vbe, wsf, wsh, jar, hta, cpl, reg) are rejected by name and can never be stored.
  - `sanitizeName`: basename only, control chars stripped, leading dots stripped, Windows reserved names (`CON/PRN/AUX/NUL/com[1-9]/lpt[1-9]`) neutralized, 140-char truncation.
  - `sniffMismatch` magic-byte checks (PNG/JPEG/GIF/WebP/PDF/ZIP) so a `.png` that is actually an EXE is detected and rejected.
  - `kindFromMagic`, `isCode`, `isTextLike`.
- `src/extract.ts`
  - `textLikePreview` (CSV rows + JSON snapshot), `imageDimensions` (real PNG/JPEG/GIF/WebP/BMP headers), `pdfTextPreview` (honest FlateDecode inflate with stream caps), `xmlToText` + tar-based `officeTextPreview` (docx/xlsx/pptx), a dispatcher `extractPreview`, and cancellation checks.
  - PDF extraction is bounded: scanner advances before work, 10,000-stream cap, whitespace collapse. Regression test locks the "Hello PDF / Second line" case.
- `src/store.ts`
  - `AttachmentManager`: streaming sha256, monotonic progress (`onProgress`), `buffer | file` sources, `index.json` metadata, max size / max total / max files with pruning, cancellation that leaves nothing behind, `save/list/get/remove/preview/totalBytes`.
- 32 unit tests, all passing; `tsc --noEmit` clean.

### 2.2 Desktop integration
- **contract.ts**: new IPC channels (`files.pick`, `files.attach`, `files.list`, `files.preview`, `files.remove`), a `files.attached` progress event, `DesktopAttachmentView` (id, name, **path resolved by main, never by the renderer**, kind, mime, size, sha256, createdAt), `DesktopAttachmentPreview`, and an optional `attachments` array on `AgentSendRequest`.
- **main/attachment-store.ts**: one shared `AttachmentManager` rooted at `WORKSPACE_ROOT/attachments`.
- **main/ipc.ts**:
  - `files.pick` → native `dialog.showOpenDialog` (multi-select) → `manager.save` with progress broadcast.
  - `files.attach` → saves already-resolved paths (drag & drop), bounded to 10 files, validated with `asStringArray`.
  - `files.list / preview / remove` with `asFileId` validation (store-generated 16-hex ids only).
  - `agentSend` now accepts attachment references validated through `asAttachmentRefs` — **only `id` + display name are checked; the stored path is looked up by main**, so a compromised renderer cannot point the agent at an arbitrary filesystem path.
- **preload/index.ts**: exposes `byai.files.{ pick, attach, fromFile, list, preview, remove }`; `fromFile(file)` uses Electron's `webUtils.getPathForFile` so a dropped `File` from the sandboxed renderer resolves to its real path in the main process.
- **renderer**: new ATTACH button, chip strip above the composer, chip click opens a live preview modal (extracted text / image dimensions / honest `reason`), chip `×` removes the stored file; drag & drop now goes through the store (the old 512 KB text-into-composer path remains only as a fallback when `webUtils` cannot resolve a path); `send()` passes attachments to the bridge and persists them with the user's message.
- **main/agent-bridge.ts**: `send()` accepts attachments.
  - A file-bearing message **never** takes the Phase 72 fast path, even when its words look local ("what time is it" + a file must still reach the model to read the file). The bridge's `pipeline.handle()` would re-classify such text and answer it instantly, so file-bearing requests run the agent directly and only file-free requests flow through the router.
  - `goalWithAttachments` appends a read-only reference (`[Attached file "…" at "…"]») with an explicit "do not execute" instruction; the path is resolved from the store by id.

### 2.3 Rendering path (why drag & drop is now "real")
Old behaviour: dropping a `.txt` read `file.text()` into the composer (≤512 KB), dropping anything else printed "not a text file".
New behaviour: a dropped file is resolved to a real path, streamed into the store with a sha256+progress event, chip-rendered with click-to-preview, and sent to the model as `<name + stored path>`. Nothing dropped is ever executed.

## 3. Test results (real runs)

| Command | Result |
| --- | --- |
| `npx tsc --noEmit -p packages/attachments` | clean |
| `npx vitest run packages/attachments --testTimeout=20000` | 3 files, **32/32 passed** |
| `npx vitest run apps/desktop/src/main/attachment-bridge.test.ts` | **4/4 passed** (new) |
| `npx vitest run apps/desktop/src/main/agent-bridge.test.ts` | **13/13 passed** (existing, store mocked for hermeticity) |
| `npx vitest run apps/desktop packages/router --testTimeout=20000` | 7 files, **111/111 passed** |
| `node scripts/build.mjs --dev` (desktop esbuild) | main + preload + renderer all produced |

New tests:
- `attachment-bridge.test.ts`: (1) a local-sounding question with an attachment is answered by the model, not locally; (2) the agent goal contains the stored path resolved from the store and an explicit "do not execute" instruction; (3) an unknown store id leaves the goal unchanged; (4) no attachments keeps the Phase 72 local gate fully intact.

## 4. Benchmark (this machine, real numbers)

`npx tsx packages/attachments/bench/bench.ts`

| Scenario | Result |
| --- | --- |
| Small file save (40 × ~1 KB), sequential | p50 **9.72 ms** · p95 17.35 ms · p99 53.52 ms (includes `index.json` rewrite per save) |
| 5 MiB streaming save (streaming sha256 + progress) | **62.94 ms total** ≈ 79.4 MiB/s; 80 progress callbacks; hash verified |
| Text preview of a 5 MiB text file (64k char cap) | 31.77 ms, 64,000 chars returned |
| PNG preview (real header dimensions) | 3.62 ms → 10×10 px |
| PDF preview (FlateDecode inflate) | 13.53 ms → `Hello PDF Second line` |
| `extractPreview` on 5 MiB text (bounded) | 28.04 ms |
| `list()` | 0.01 ms/call |
| `get(id)` | 0.01 ms/call |

A file `pick`/drop on the desktop adds one `save()` (~10 ms for a small file) plus one `preview()` on chip click (~2–30 ms depending on format). That is the end-to-end "attach → visible chip" latency; it is bounded and fully local, i.e. the "fast" in Phase 73.

## 5. Security properties

1. Forbidden executables and script types are rejected by extension and (for the risky-but-allowed formats) by magic-byte sniffing. No attached file is ever executed or auto-opened.
2. All stored bytes live under `WORKSPACE_ROOT/attachments`; names are sanitized to a basename; stored paths are app-generated ids. The renderer never supplies a path to the agent — the bridge resolves it from the store, and only for ids the store actually owns.
3. No automatic Knowledge ingestion: an attachment reaches the model only as a `[Attached file …]` read reference, and the prompt explicitly forbids executing it.
4. IPC is validated at the boundary (`asStringArray`, `asFileId`, `asAttachmentRefs`, bounded counts ≤ 10/20). The preload only exposes the declared channels to the sandboxed renderer.
5. Cancellation mid-save removes the partially written file; bounds (50 MiB per file, 512 MiB total, 200 files default) are enforced with pruning.

## 6. Honest limitations

- The heavy path's real bound is still the provider deadline × max iterations; the desktop does not claim to abort a model run (unchanged from Phase 72).
- Streaming the final answer token-by-token remains a documented nice-to-have, untouched here.
- PDF/Office preview is text-extraction only; no layout fidelity, no scanned-image OCR (honest `reason` returned instead).
- The `webUtils.getPathForFile` fallback means older Electron packaging that cannot resolve a path degrades to the previous paste-into-composer behaviour rather than failing silently.

## 7. Reproduction

```
npx tsc --noEmit -p packages/attachments
npx vitest run packages/attachments --testTimeout=20000
npx vitest run apps/desktop/src/main/attachment-bridge.test.ts --testTimeout=20000
npx vitest run apps/desktop packages/router --testTimeout=20000
npx tsx packages/attachments/bench/bench.ts
cd apps/desktop && node scripts/build.mjs --dev
```

Phase 74 (multi-model orchestrator) is the next phase and is not part of this report.
# Phase 7 Report — BY AI Knowledge Engine + Teachable AI + Long-Term Memory

Status: **DONE (verified)** — knowledge engine (files/dirs/URLs/projects),
teachable long-term memory with conflict resolution, honest hybrid search,
agent context retrieval, CLI (`learn`/`teach`/`knowledge`/`memory`/`project
index`), JSON-file persistence when the DB is offline, security isolation and
full test/lint/typecheck/build passes. Live AI acceptance remains blocked only
by OpenAI credit balance (inherited from Phase 6). Nothing in this report
claims a test passed that was not actually run.

---

## 1. Checklist

| # | Requirement | Status | Evidence |
|---|-------------|--------|----------|
| 1 | Learn from a document | ✅ | `byai learn <file>` → `importFile` → extract → redact → chunk → embed → store (`packages/knowledge/src/knowledge-service.ts`) |
| 2 | Learn from a folder | ✅ | `byai learn dir <folder>` → `walkDirectory` honours `.gitignore`/`.byaiignore`, skips `.env*`/keys/`node_modules` (tested) |
| 3 | Learn from a URL | ✅ | `byai learn <url>` → SSRF guard + robots.txt + size/time caps + HTML text extraction (tested) |
| 4 | Supported formats: txt/md/code | ✅ | `extract.ts` text + code detection; `languageFor` tags code chunks |
| 5 | DOCX support | ✅ | `docx.ts` hand-rolled ZIP parser + XML strip (tested with a real minimal docx) |
| 6 | PDF support (best-effort) | ✅ | FlateDecode + `Tj`/`TJ` extraction; empty scans reported `PDF_EMPTY`, never silent |
| 7 | Project knowledge map | ✅ | `byai project index <dir>` → `buildProjectIndex` (files/symbols/entries/languages) stored as a knowledge source |
| 8 | Chunking with context | ✅ | `chunkText`; chunks carry `header`, `lineStart/lineEnd`, `language` |
| 9 | Hybrid search (vector+keyword) | ✅ | combined scoring → `mode` per hit; report says which mode was used |
| 10 | Honest fallback when no embeddings | ✅ | `vectorReady=false`, search reports `KEYWORD (embeddings unavailable — keyword fallback)` (tested) |
| 11 | Embedding enablement | ✅ | `byai knowledge rebuild`; provider-less runs say so honestly; never a fake vector (AI `embed()` returns `[]`, tested contract) |
| 12 | Relevance tiers + per-source dedupe | ✅ | high≥35 / medium≥15 / low; best hit per source so one doc can't crowd others (tested) |
| 13 | Search report (mode/tokens) | ✅ | `searchDetailed` returns `candidateChunks`, `selectedChunks`, `contextTokens`, `vectorActive` |
| 14 | List/status/inspect/remove/refresh | ✅ | `byai knowledge list|status|collections|search|inspect|remove|refresh|rebuild` (live-verified) |
| 15 | Teach AI (long-term memory) | ✅ | `byai teach <key> "<value>"` interactive preview + confirm (live-verified, persists across processes) |
| 16 | Memory categories | ✅ | fixed set `USER_PREFERENCE…IMPORTANT_EVENT`; any string accepted for back-compat (tested) |
| 17 | Memory confidence + importance | ✅ | HIGH/MEDIUM/LOW ↔ 1.0/0.7/0.4; importance 1–10 (tested) |
| 18 | Memory conflict resolution | ✅ | user instruction > fact, then confidence, then source-backed, then IMPORTANT_EVENT, then newest; decision+reason returned (tested) |
| 19 | Memory expiration & pruning | ✅ | `--expire`; pruned on list/stats/search (tested) |
| 20 | Memory capacity eviction | ✅ | expires first, then low-importance, keeping IMPORTANT_EVENT + high-importance (tested — bug found+fixed: eviction was inverted) |
| 21 | Memory recall (ranked) | ✅ | `byai memory search` — keyword rank, honest `mode:'keyword'`, confidence+importance boost (tested) |
| 22 | User isolation | ✅ | entries scoped per user; one user cannot list another's (tested) |
| 23 | Memory → agent context | ✅ | `retrieveAgentContext` (runtime) injects top memory hits as context only |
| 24 | Knowledge → agent context | ✅ | same retrieval path with token budget; `agent.retrieval` trace event |
| 25 | Retrieval = context, never permission | ✅ | context-in/prompt-only; approvals unchanged; documented in `docs/*.md` |
| 26 | Persistence across processes (DB offline) | ✅ | JSON-file backends `workspace/temp/{knowledge,memory}.json`, atomic writes; live-verified (teach → new process → list) |
| 27 | Database backend schema | ✅ | `KnowledgeSource`(+status/hash/sizeBytes/error/url), `KnowledgeChunk`(+page/lineStart/lineEnd/header/language), `Memory`(+confidenceLevel/importance/projectId/lastUsedAt/expiresAt); `prisma generate` re-ran |
| 28 | Security: redaction at import | ✅ | `SecretRedactor` applied to every doc/value; `redacted:true` flag; `hunter2` in a doc never reaches storage (tested) |
| 29 | Security: sensitive memory keys refused | ✅ | `SENSITIVE_KEY_REJECTED` for `password/token/secret/api_key/…` (tested) |
| 30 | SSRF + robots + caps for URLs | ✅ | blocked hosts (`127.*`, `localhost`, `192.168.*`, …), robots disallow, 10s/2MB (tested) |
| 31 | Background learn | ✅ | `byai learn <target> --background` via existing job-file mechanism (`kind:'learn'`) |
| 32 | Doctor checks knowledge/memory | ✅ | `knowledge`, `knowledge-vector`, `knowledge-keyword`, `embeddings`, `memory` with honest OK/WARN (live-verified) |
| 33 | Web bridge keeps compiling | ✅ | `apps/web/api/knowledge` supplies new required columns; root `tsc --noEmit` = 0 |
| 34 | Tests added | ✅ | `packages/knowledge/src/phase7.test.ts` (14) + `packages/memory/src/phase7.test.ts` (15) |
| 35 | Docs | ✅ | `docs/knowledge.md`, `docs/memory.md`, `docs/privacy.md`, `docs/knowledge-security.md` |

---

## 2. What was actually executed this session

- `npx tsc --noEmit` → **0 errors**
- `npx vitest run` → **17 files / 135 tests passed** (was 15/106 at Phase 6 end)
- `npm run build` → **green**
- `npm run lint` → **0 errors** (47 pre-existing `any` warnings remain, none fatal)
- **Live acceptance (DB offline path)**, all verified in real processes:
  - `byai teach "deploy cadence" "every Friday" --category WORKFLOW --confidence HIGH` → stored
  - fresh process `byai memory list` → entry present (**JSON-file persistence works**)
  - `byai learn dir test-knowledge --collection docs` → 2/2 files imported (keyword mode, honest note)
  - `byai knowledge search "how does login authentication work"` → mode keyword + report + hit with line-range
  - `byai knowledge status` → 2 sources, 1 collection, vector INACTIVE with honest guidance
  - `byai knowledge collections` → `docs` + description
  - `byai project index test-knowledge` → project map stored as a source
  - `byai config privacy` → posture summary
  - `byai doctor` → knowledge/memory/embedding checks with OK/WARN labels
  - second `byai teach` (`DECISION`) → appears alongside first in a fresh `memory list`

### Bugs found by tests this session (each fixed + kept covered)
1. **Nested ignore-rule crash**: `ignore@5` throws on paths escaping the rule's
   base (`../…`) during a recursive walk — fixed with a scope guard in
   `dir-ingest.ts`.
2. **Eviction was inverted**: `enforceCap` evicted the *most important* entry
   first (ascending keep-key picked the wrong end). Fixed in `memory-service.ts`.
3. **Conflict-resolver source masking**: incoming records inherited
   `existing.source`, so "source-backed beats unsourced" never fired. Fixed to
   evaluate provenance against the raw incoming record (`memory-conflict.ts`).

### New tests added this session
| File | Coverage |
|------|----------|
| `packages/knowledge/src/phase7.test.ts` (14) | DOCX extraction + mime detection + non-zip error; dir-walk ignore/`.byaiignore`/secret-skip; URL SSRF `BLOCKED_HOST`, robots disallow, HTML extraction; honest keyword fallback; vector mode + tiers; hash dedupe → `UPDATED`; per-source dedupe; import redaction; JSON-file backend round-trip |
| `packages/memory/src/phase7.test.ts` (15) | categories/back-compat; confidence mapping; sensitive-key refusal + value redaction; conflict rules (user-instruction wins, preference blocks fact, higher confidence, source-backed, IMPORTANT_EVENT>CONTEXT, legacy entries w/o confidence); expiry prune; importance-aware cap; honest keyword recall; user isolation; JSON-file round-trip |

---

## 3. Files created/modified this session

**Knowledge (`packages/knowledge`)**
| File | Change |
|------|--------|
| `src/types.ts` | `KnowledgeSourceStatus` (+`UPDATED`), `SearchMode`, chunk/source records (+header/lineStart/lineEnd/language/status/hash/sizeBytes/error/url), `upsertSourceByHash`, `KnowledgeRetrievalReport`, stats with `vectorReady` |
| `src/in-memory-backend.ts`, `src/database-backend.ts` | new fields + `upsertSourceByHash` |
| `src/json-file-backend.ts` | **NEW** — JSON-file backend (atomic tmp+rename) |
| `src/docx.ts` | **NEW** — minimal ZIP central-directory reader + WordprocessingML → text |
| `src/extract.ts` | DOCX + `extractTextFromBuffer` + buffer PDF |
| `src/ingest.ts` | `sha256Hex`, `lineRange`, `detectHeader`, `languageFor`, regex `scanCodeSymbols` |
| `src/dir-ingest.ts` | `walkDirectory`, ignore rules, secret-file skip |
| `src/url-ingest.ts` | `validateUrl`/SSRF, robots.txt, `fetchUrl`, `extractHtml` |
| `src/project-index.ts` | `buildProjectIndex` + markdown renderer |
| `src/knowledge-service.ts` | `importFile/Text/Url/Dir/Project`, `refresh`, `rebuildEmbeddings`, `search(Detailed)`, redaction, dedupe, tiers, token budget |
| `src/index.ts` | exports + `createKnowledgeService({backend?})` |

**Memory (`packages/memory`)**
| File | Change |
|------|--------|
| `src/memory-conflict.ts` | **NEW** — `resolveMemoryConflict` (decision+reason) |
| `src/memory-service.ts` | categories, confidence, importance, `searchRanked`, `prune`, `markUsed`, `stats`, importance-aware `enforceCap` |
| `src/json-file-backend.ts` | **NEW** — JSON-file backend |
| `src/in-memory-backend.ts`, `src/database-backend.ts` | extended columns |
| `src/index.ts` | exports `MEMORY_CATEGORIES`, resolver, backend factory w/ `backend?` |

**Runtime / Agent / AI**
| File | Change |
|------|--------|
| `runtime/src/runtime.ts` | file backends when DB offline; `retrieveAgentContext` (knowledge+memory, budgets, warnings); doctor checks |
| `agent/src/types.ts`, `AgentRunner.ts` | `AgentContextSource`, `AgentRetrievalContext`, `agent.retrieval` event, context injection |
| `ai/src/openai-compatible.ts`, `demo-provider.ts` | `embed()` returns `[]` (never fake vector); `embeddingsConfigured` |

**CLI**
| File | Change |
|------|--------|
| `commands/learn.ts` | file/dir/url, `--collection`, `--background`/`--bg-job` |
| `commands/teach.ts` | **NEW** — interactive confirm + categories/confidence/importance/expire/project |
| `commands/knowledge.ts` | list/status/collections/search/inspect/remove/refresh/rebuild |
| `commands/memory.ts` | list/search/inspect/forget/stats/clear |
| `commands/project.ts` | `index <dir>` |
| `commands/config.ts` | `privacy` posture |
| `background.ts`, `index.ts`, `shell.ts`, `ui.ts` | learn background jobs, dispatch, help |

**Schema / web**
| File | Change |
|------|--------|
| `packages/database/prisma/schema.prisma` | additive columns (generated client regenerated) |
| `apps/web/src/app/api/knowledge/route.ts` | supplies new required fields |

---

## 4. DB migrations

Additive only. `npx prisma generate` re-ran (works offline). No destructive
change; new columns back the new fields when the database is online.

---

## 5. New commands this session

- `byai learn <file> | dir <folder> | <https-url> [--collection C] [--background]`
- `byai teach <key> "<value>" [--category C] [--confidence HIGH|MEDIUM|LOW] [--importance 1-10] [--project P] [--expire Nd]`
- `byai knowledge list | status | collections | search <q> | inspect <name|id> | remove <name> | refresh <name|id> | rebuild`
- `byai memory list | search <q> | inspect <key> | forget <key> | stats | clear [category]`
- `byai project index <dir> [--collection C]`
- `byai config privacy`

---

## 6. Environment variables

- `AI_API_KEY` + `AI_MODEL` set in `.env` (git-ignored) — inherited from Phase 6.
- New: `AI_EMBEDDING_MODEL` (e.g. `text-embedding-3-small`) + valid key enables
  vector search; without it, search runs honest keyword mode and `doctor` shows
  `knowledge-vector: WARN (honest degradation)`.

---

## 7. Known limitations / honest gaps

- **Live AI acceptance is still blocked** on OpenAI credit balance
  (`credit_balance_exhausted`, Phase 6). All Phase 7 mechanics were verified
  with real local data (teach/learn/search/persistence) that never needs an AI
  call. Full `byai run` acceptance remains pending top-up:
  `node node_modules/tsx/dist/cli.mjs cli/src/index.ts run "create a Node.js API called hello-agent with one /hello endpoint"`.
- Vector search untested live (no embedding credits). The contract is verified
  via a deterministic test provider and honestly degrades to keyword.
- Redaction matches documented high-signal patterns; bespoke secrets inside
  prose are not detected (stated in `docs/privacy.md`).
- PDF/DOCX parsing is best-effort, not a full renderer.
- Database backend paths are typechecked/generated but not exercised against a
  live Postgres this session (DB offline); file + in-memory backends carry the
  verified persistence guarantee.

---

## 8. Exact verification commands

```powershell
npx tsc --noEmit                    # 0 errors
npx vitest run                      # 17 files / 135 tests
npm run build                       # green
npm run lint                        # 0 errors (47 pre-existing any-warnings)

# live CLI (DB offline path — JSON-file persistence)
node node_modules/tsx/dist/cli.mjs cli/src/index.ts teach "deploy cadence" "every Friday" --category WORKFLOW --confidence HIGH
node node_modules/tsx/dist/cli.mjs cli/src/index.ts memory list
node node_modules/tsx/dist/cli.mjs cli/src/index.ts learn dir test-knowledge --collection docs
node node_modules/tsx/dist/cli.mjs cli/src/index.ts knowledge search "login authentication"
node node_modules/tsx/dist/cli.mjs cli/src/index.ts project index test-knowledge
node node_modules/tsx/dist/cli.mjs cli/src/index.ts config privacy
node node_modules/tsx/dist/cli.mjs cli/src/index.ts doctor
```

---

## 9. What is needed to finish

- **Credits** on the OpenAI account, then the Phase 6 acceptance line
  (§7). Expect the agent to plan → approve diff → write
  `workspace/…/hello-agent/hello.js` → COMPLETED, and `byai knowledge search`
  to surface the new project's docs after a `byai project index`.
- Optional follow-ups: vector search live verification with a real embedding
  model, live Postgres run for both backends, chunk-page support for PDF
  page-level citations (fields already in schema).
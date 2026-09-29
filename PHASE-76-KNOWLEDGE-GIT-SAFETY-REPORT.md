# PHASE 76 — KNOWLEDGE/STUDY MODE + GIT SAFETY REPORT

**Status: READY (guard layers shipped, unit-verified) / PARTIAL (vision/OCR source types, multi-model knowledge pipeline)**
**Date:** 2026-09-29
**Machine:** Windows 11, Node v24.21.0
**BY HOMIE / localhost:3000:** untouched (verified by source search + existing guard tests)

---

## 1. THE INCIDENT (ROOT CAUSE)

A "study / knowledge" request caused:

```
git checkout -b new-project
git commit -m "initial project setup"
```

Source search confirms **no surface in this repository contains** those exact
strings, and **no git tool offers branch/checkout**. `git-tools.ts` only ships
`git.status`, `git.diff`, `git.log` (read-only) and `git.commit` — and
`git.commit` refuses to run in a folder that is not already a repository
(`git-tools.ts:96-99`). The commands were **model-generated**: the request
went to a chat path whose system prompt still described project/git tools, the
LLM invented a project called "new-project" and called (or planned) mutating
git commands. The failure class is: *a knowledge/study request reaching the
full plan+tool agent with an unrestricted toolbox.*

## 2. WHY IT COULD HAPPEN (PRE-FIX GAP)

Before Phase 76 the tool loop had no per-intent tool policy:

- `AgentRunner.toolSchemas(goal)` offered **every enabled tool** — including
  `terminal.execute` → any `git …` command — for any request that reached the
  agent, including study/knowledge requests.
- The desktop chat gate only split FAST_LOCAL vs. heavy; everything else
  (including "study X") fell into the heavy path with the full tool set.
- Git-only read tools existed but no intent gating prevented `terminal.execute`
  `git checkout -b …` + `git commit …` after a user approval prompt.

## 3. THE FIX — DEFENSE IN DEPTH (5 LAYERS)

| # | Layer | Where | Effect |
| --- | --- | --- | --- |
| 1 | Intent classifier gating | `packages/agent/src/intent-router.ts` | `routeUserMessage` classifies `study/learn/research/remember` as `KNOWLEDGE_STUDY` (learn-before-project/security ordering), returns `toolWorkflow:false`. Git wording → `GIT`. Project/create → `PROJECT_TASK`. Unknown → `GENERAL_CHAT`. |
| 2 | Per-intent tool allowlist (offer-time) | `intent-router.ts` `INTENT_TOOL_ALLOWLIST` + `intentAllowsTool` | Knowledge/study/document/file/image modes are offered **only** read tools (`knowledge.search`, `filesystem.read/list/search`); `git.*` requires the `GIT` intent; the model can never be *offered* `terminal.execute`/git-write for a study request. |
| 3 | Execution-time gate (defense for hallucinated calls) | `packages/agent/src/AgentRunner.ts:237-250` | Even if the model calls a tool that was never offered, `intentAllowsTool` refuses it at execution (`TOOL_BLOCKED_BY_INTENT`), recording `withheldTools` on the trace. |
| 4 | Desktop knowledge path (no agent loop at all) | `apps/desktop/src/main/agent-bridge.ts:127-134,321-384` | `KNOWLEDGE_STUDY`/`KNOWLEDGE_QUERY` → `runKnowledge`: model answer over `retrieveAgentContext` via `ConversationalEngine`. The planner, tool registry, projects and git are **structurally absent** from this path. Attachments → read-only `DOCUMENT_ANALYSIS`. |
| 5 | Shell-layer GitSafetyGuard | `packages/tools/src/terminal-tool.ts:52-64`, `packages/security/src/git-safety.ts`, `packages/tools/src/git-tools.ts:96-99` | Any `git commit/checkout/push/pull/branch/merge/rebase/init` run through `terminal.execute` first verifies `git rev-parse --is-inside-work-tree`; non-repo → refused. `git reset`/`git clone` are never executed. `git.commit` refuses non-repos. |

Every chat surface shares the same protected loop: desktop (`agent-bridge`
→ `runtime.agent` = `AgentRunner`), CLI (`shell`/`ask` → `AgentRunner`), and
web (`apps/web/src/lib/agent.ts` → `AgentRunner`, terminal disabled by default).

## 4. KNOWLEDGE/STUDY MODE (SHIPPED)

- **Knowledge sources** carry the spec fields:
  `name` (title), `type` (sourceType), `path`, `url`, `collectionName`,
  `hash` (contentHash, upsert-by-hash), `sizeBytes`, `metadata`,
  `createdAt` (dateAdded) — `packages/knowledge/src/types.ts`.
- **User-material processing** — PDF (page-aware best-effort, never fabricated
  page numbers), DOCX (ZIP container), TXT/MD/JSON/CSV — `packages/knowledge/src/extract.ts`,
  DOCX at `docx.ts`; attachments store with validation in `packages/attachments`.
- **Knowledge chat**: desktop `runKnowledge` over retrieval; `ConversationalEngine`
  (`packages/agent/src/chat-engine.ts`) answers with history + retrieved context.
- **Source citations**: `KnowledgeSearchHit.citation` + renderer surfaces
  `knowledgeSources` from `agent.retrieval` (only sources actually retrieved).
- **Learning memory**: `AgentMemory` (session decisions/actions) + runtime
  long-term memory/store. Retrieval enforced with a token budget (limit 5,
  budget 6000 — `runtime/src/runtime.ts:646`).
- **Read/write separation**: knowledge modes get read tools; only explicit
  `GIT`/`PROJECT_TASK`/etc. can touch project/git/shell.
- **Clean chat UI**: renderer boots with "Clean startup (spec 2/21)" — no
  RUNTIME READY / BOOT / task ids / tool list in the chat; diagnostics are kept
  in the developer drawer (`apps/desktop/src/renderer/renderer.ts:1000,1733`).
- **Fast paths preserved**: FAST_LOCAL (hello/time/date/math) still bypasses the
  model entirely (`agent-bridge.ts:119-125`).

## 5. VERIFICATION (RUN THIS SESSION)

```
npx vitest run --reporter=basic --testTimeout=30000 \
  packages/agent/src/phase76.test.ts      → 22 passed
  packages/agent/src/intent-router.test.ts → 21 passed
  packages/agent/src/AgentRunner.test.ts   →  5 passed
  packages/agent/src/chat-engine.test.ts   →  7 passed
  packages/knowledge/src/knowledge.test.ts →  9 passed
  packages/tools/src/terminal-tool.test.ts →  5 passed
  packages/security/src/security.test.ts   → 17 passed
```
Total safety/knowledge-chain: **86/86 passed**.

## 6. HONEST REMAINING GAPS

- **Image sources**: `extract.ts` supports text/PDF/DOCX but image *content*
  (scene/photo text) needs the vision pipeline; images are not silently
  OCR'd or claimed readable.
- **Multi-model knowledge pipeline**: knowledge answers use the runtime's
  single configured provider; the orchestrator's multi-model roster is not yet
  wired into the knowledge path.
- **Terminal git-write via approval**: a user may still *approve* a git command
  in an unrestricted intent; guards verify repo state but do not stop an
  explicitly approved git-op (approval is the user's own decision).
- Manual acceptance runs (desktop voice/chat, CLI `byai`, web) were not
  re-executed this session; unit/level coverage above is green.

## 7. FILES THAT IMPLEMENT PHASE 76

Created earlier + verified now: `packages/security/src/git-safety.ts`,
`packages/tools/src/terminal-tool.ts`, `packages/tools/src/git-tools.ts`,
`packages/agent/src/intent-router.ts`, `packages/agent/src/AgentRunner.ts`,
`packages/agent/src/chat-engine.ts`, `packages/agent/src/prompts.ts`
(scoped plan prompt; no auto-project/auto-init), `packages/agent/src/phase76.test.ts`,
`apps/desktop/src/main/agent-bridge.ts` (`runKnowledge` + intent gate).
This report: `PHASE-76-KNOWLEDGE-GIT-SAFETY-REPORT.md`.
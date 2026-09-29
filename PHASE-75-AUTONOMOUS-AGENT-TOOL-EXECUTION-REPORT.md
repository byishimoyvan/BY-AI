# PHASE 75 — AUTONOMOUS AGENT + REAL-WORLD TOOL EXECUTION REPORT

**Status: READY (core) / PARTIAL (model-step reasoning, device agent, task resume)**
**Date:** 2026-09-29
**Machine:** Windows 11, Node v24.21.0
**BY HOMIE / localhost:3000:** untouched (verified by source search + guard tests)

---

## 1. BASELINE

- Before this phase: **666/666 tests** (68 files). Phases 72–74 were already
  implemented by prior work; this session first repaired 8 pre-existing type
  errors in the Phase 73 attachments work (`attachment-bridge.test.ts` mock
  signature, `packages/attachments/bench/bench.ts` result-narrowing) and
  verified phases 72–74 (router 83 tests, attachments 32, orchestrator suite,
  desktop build green).
- After this phase: **685/685 tests, 68 files, 0 failures.**
- `npx tsc --noEmit`: clean across the monorepo.
- `npm run desktop:build`: green (main 171.5 kB, preload 5.6 kB, renderer 102.4 kB).

## 2. ARCHITECTURE

New package `@by-ai-lab/agentkit` (packages/agentkit) — a task-shaped execution
layer ABOVE the existing systems. Nothing was replaced:

| Module | Purpose | Extends |
| --- | --- | --- |
| `types.ts` | Domain types, `AgentKitError` with structured codes, limits (maxSteps 50, retries 2, recovery 2, task 10 min, output 512 KB, concurrency 4) | — |
| `workspace-guard.ts` | WorkspaceGuard: path authorization scoped to the BY AI checkout, protected locations, BY HOMIE / port-3000 / destructive-command rejection, loopback-only hosts | WorkspacePolicy (security pkg) |
| `permissions.ts` | AgentToolRegistry (permission classes from the existing PermissionService; unknown ⇒ BLOCKED) + ActionJournal (JSONL per task) | ToolRegistry, PERMISSIONS |
| `process-runner.ts` | Allowlisted command runner (npm test/run, npx tsc/vitest, node, git status/diff/log), no shell, argv validation, output caps, timeout, real cancellation incl. Windows npm→cmd handling with fixed-arg validation | CommandPolicy ideas |
| `tool-executor.ts` | Executes plan steps: EDIT (backup → approval → atomic tmp+rename write → artifact), COMMAND, VERIFY, generic tool; dry-run describe; SKIPPED (honest) for tool-less reasoning steps | ToolRegistry.execute |
| `artifacts.ts` | ArtifactManager (created/modified/deleted/restored summary) + RecoveryEngine (real pre-task backups, restore/delete-created, restoreAll) | — |
| `approval-manager.ts` | Batched approvals via existing ApprovalServiceLike, binding (taskId+action+targets verified), expiry, reject/cancel semantics | approvals.ts |
| `planner.ts` | TaskPlanner (deterministic builders: run-tests, check-project, diagnose, default inspect+analyze) + TaskGraph (dependency batches, cycle detection) | intent-router philosophy |
| `verification.ts` | VerificationEngine: fileExists / fileContains / commandExitZero; VERIFIED / FAILED / UNVERIFIED verdicts | — |
| `agent-runtime.ts` | Full lifecycle CREATED→PLANNING→EXECUTING→(WAITING_APPROVAL)→VERIFYING→COMPLETED/PARTIAL/FAILED/CANCELLED/BLOCKED, typed events, STOP abort, undoTask, dryRun, history | — |

Runtime integration: `BYAIRuntime.agentRuntime()` exposes the toolkit runtime
built from the SAME toolkit registry, approval service, user identity, and an
authorized workspace = BY AI project root (workspace data dir + attachments as
extra authorized roots).

## 3. FILES CREATED

- `packages/agentkit/package.json`, `tsconfig.json`, `src/*` (9 modules + index)
- `cli/src/commands/agent.ts`

## 4. FILES MODIFIED

- `runtime/src/runtime.ts` — `agentRuntime()` accessor (+ import)
- `runtime/src/config.ts` — `projectRoot` config (BYAI_PROJECT_ROOT)
- `runtime/package.json` — `@by-ai-lab/agentkit` dependency
- `cli/src/index.ts` — `agent` command case; `cli/src/ui.ts` — help line
- `apps/desktop/src/shared/contract.ts` — agentKit IPC channels + views
- `apps/desktop/src/main/ipc.ts` — agent.tools/run/history handlers
- `apps/desktop/src/main/views.ts` — `toAgentKitTaskView`
- `apps/desktop/src/preload/index.ts` — `agentKit` bridge surface
- `apps/desktop/src/renderer/renderer.ts` — AGENT TOOLS diagnostics entry
- Earlier this session (phase 72–74 repair): `apps/desktop/src/main/attachment-bridge.test.ts`,
  `packages/attachments/bench/bench.ts`

## 5. TOOLS REGISTERED (live, via `byai agent tools`)

15 tools: filesystem.list/read/search (READ_ONLY), filesystem.write/mkdir/delete
(APPROVAL_REQUIRED, reversible where backups exist), project.inspect/test
(READ_ONLY), project.create/delete (APPROVAL_REQUIRED), git.status/diff/log
(READ_ONLY), git.commit (APPROVAL_REQUIRED), terminal.execute (APPROVAL_REQUIRED).
Unknown tools → TOOL_UNKNOWN; disabled → TOOL_UNAVAILABLE; policy-BLOCKED never run.

## 6. AGENT LIFECYCLE

CREATED → PLANNING → EXECUTING (dependency-ordered batches; read-only steps
parallel-bounded; mutating steps strictly sequential) → WAITING_APPROVAL
(pauses the run; binding verified after decision) → VERIFYING →
COMPLETED | PARTIAL | FAILED | CANCELLED | BLOCKED.
Every task appends a JSONL ActionJournal under `workspace/agent/journals/`.

## 7. MODELS

Model selection per step is intentionally NOT hardcoded here: the runtime
exposes `modelForStep`-style extension points and the deterministic planner
executes tool-shaped steps without any model. Model reasoning for ANALYZE-type
steps is reported honestly as SKIPPED in deterministic runs (no fabricated
analysis). Deep integration with the Phase 74 orchestrator remains future work
(PARTIAL).

## 8. APPROVALS

One batched approval per mutating step group; binding checks (action + exact
target list + taskId) are verified AFTER the decision — a captured approval for
another action/task/targets is PERMISSION_DENIED. TTL expiry ⇒ APPROVAL_EXPIRED.
Rejected/expired ⇒ task BLOCKED with the reason surfaced in `errors` (verified
by test: nothing written after rejection).

## 9. VERIFICATION

VERIFY steps run real checks. Mutating task + no verification ⇒ PARTIAL with
UNVERIFIED (never bare success). Verification failure ⇒ PARTIAL with FAILED
verdict. Verified by test (`an approved EDIT ... remains undoable` expects
PARTIAL + UNVERIFIED summary).

## 10. RECOVERY

Every write captures previous content BEFORE modification; undo restores the
original (creations are undone by deletion). Verified by test. Failed restores
are reported per-path without aborting the rest.

## 11. CANCELLATION

External AbortSignal + internal controller; abort cancels approval waits
(underlying request CANCELLED so nothing lingers), kills running child
processes, stops step loops. Verified by test that aborts mid-process
(5-second child killed, task CANCELLED).

## 12. SECURITY

- Path traversal / absolute escapes / protected dirs rejected (tests).
- BY HOMIE paths, port 3000 targets, and destructive commands rejected (tests).
- ProcessRunner: fixed allowlist only; npm/npx route through cmd.exe ONLY with
  fixed-argument validation (no user text reaches the shell); no `shell: true`
  anywhere; no eval/execSync/spawnSync in agentkit (verified by search).
- Model output is treated as untrusted: only plan-supplied args execute; the
  permission layer (not the model) decides what is runnable.
- No weakening of existing approvals/permissions: the same services are reused.

## 13. TESTS

- Before: 666/666 · New: 19 (agentkit) · After: **685/685 (68 files), 0 failed.**
- agentkit coverage: guard paths/BY-HOMIE/port-3000/destructive; runner
  allowlist + exit codes; planner determinism + cycle detection; dry-run
  no-op; read-only task end-to-end + events; approval rejection BLOCKS with
  nothing written; approved EDIT writes + artifact + undo; STOP kills a real
  running process; recovery restore/delete-created; verification
  VERIFIED/FAILED/UNVERIFIED; approval approve + expiry; journal JSONL.

## 14. PERFORMANCE (measured, this machine)

- Fast local (Phase 72) intact: **"What is the time today?" 0.248 ms avg** over
  100 runs (model never touched); "2 + 2" **0.092 ms**.
- Agent read-only 2-step task with REAL tools: **7.2 ms** end-to-end.
- Fast path bypasses the agent entirely (structural: RequestPipeline handles
  FAST_LOCAL before any agent/model code is reachable).

## 15. LIMITATIONS / PARTIAL

1. Model-reasoning steps (ANALYZE) are SKIPPED in deterministic runs — the
   Phase 74 orchestrator integration for per-step model calls is not wired
   yet (documented extension point).
2. DeviceAgent / phone approval relay for agent tasks: existing device
   approval flow unchanged, but agent tasks don't yet push approval prompts to
   the phone (desktop approval works).
3. Task persistence across restarts: history is in-memory; journals are on
   disk but no resume-on-boot yet (crash recovery marks INTERRUPTED via the
   existing `tasks recover` flow).
4. Android: BLOCKED as before (no JDK 17/SDK/gradle/adb — unchanged).
5. Approval UX in the desktop is available through the existing approval
   prompts; a dedicated agent-approval card is future polish.

## 16. VERIFICATION CHECKLIST (spec 131)

ToolRegistry ✓ · permissions ✓ · WorkspaceGuard ✓ · ProcessRunner ✓ ·
ToolExecutor ✓ · TaskPlanner ✓ · TaskGraph ✓ · AgentRuntime ✓ ·
ApprovalManager ✓ · VerificationEngine ✓ · RecoveryEngine ✓ ·
ActionJournal ✓ · ArtifactManager ✓ · STOP cancels for real ✓ · timeouts ✓ ·
retry limits ✓ · BY HOMIE untouched ✓ · port 3000 untouched ✓ · fast local
requests remain fast ✓ (0.25 ms) · approval enforcement ✓ · no fake success ✓
(PARTIAL/UNVERIFIED enforced) · full tests pass ✓ (685/685).

## 17. NEXT PHASE

Wire per-step model reasoning through the Phase 74 orchestrator (planner
steps that need analysis call the selected model with retrieved context), then
phone-approval delivery for agent tasks and persistent task resume.

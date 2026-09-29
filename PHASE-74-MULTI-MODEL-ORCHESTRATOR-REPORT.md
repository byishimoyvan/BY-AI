# Phase 74 — Multi-Model Orchestrator

**Goal:** a full multi-model orchestrator for BY AI: an honest model *registry* (from probes, never guesses), a *classifier* that decides what a request needs, a *selector* that builds a capability-aware plan (vision/coding/reasoning/embeddings/general), a bounded *execution engine* with fallback, escalation/de-escalation and a verification reviewer, *health* + *resource* management, *context* budgeting, a *composer* that never leaks switching, and surfaced on the **CLI**, the **desktop panel** and **`ai models`** semantics — all local-first, all honest (no fabricated "READY", no silent cloud fallback).

## What was built

### The engine (`packages/orchestrator`, `@by-ai-lab/orchestrator`)

| Module | Responsibility |
| --- | --- |
| `types.ts` | `ModelRole` (`PRIMARY`/`REVIEWER`/`FALLBACK`/`EMBEDDER`), `TaskType` (23 types), `TaskComplexity` (`LOW`/`MEDIUM`/`HIGH`), `TaskProfile`, `PlanStep`, `ModelExecutionPlan`, `OrchestrationSettings`, `Confidence`, `Evaluation`, `ExecutionAttempt`, `OrchestratedResult`, `ModelProfile`, `HardwareProfile`, `ResourceState`, `HealthRecord`. |
| `catalog.ts` | `KNOWN_FAMILIES` (supported family specs: Qwen3, Gemma, Llama 3.2, DeepSeek-R1, Qwen Coder, Qwen2.5 Coder, Gemma Vision, Moondream, nomic-embed-text, EmbeddingGemma) + capability lookup. |
| `registry.ts` | `buildRegistry()` — detected models → `ModelProfile[]` with honest `role` (CODER/REASONER/VISION/EMBEDDER/GENERAL), `speedClass` (fast/medium/slow), `estimatedMemoryGB | undefined`, `fallbackOrder` (capability-aware), `stableId`, `displayName`; offline/unreachable → `health: 'failed'`, role GENERAL. |
| `detect.ts` | reachability probe — models are READY **only** when the server answers; a down server → recorded problem, never a false READY. |
| `classify.ts` | `classifyRequest()` — `routeRequest` category + text + attachments → `TaskProfile`. Attachments: image→OCR/IMAGE_ANALYSIS, PDF→PDF_ANALYSIS, code files→coding. `COMPLEX_AGENT` → HIGH complexity (never downgraded by a short prompt). |
| `select.ts` | `selectPlan()` — capability-aware selection; vision requests **never** get a text-only model; coding→CODER role, reasoning→REASONER role; **de-escalation**: LOW-complexity general tasks clamp speed preference to `fast` (smallest capable model, never the biggest); reviewer step spliced at index 1 when verification enabled; manual override respected verbatim or reported honestly; `noneReason` for capability gaps such as no vision model. |
| `evaluate.ts` | routing/reliability evaluator (HIGH/MEDIUM/LOW/FAILED + kinds: empty, unsupported, too-short, tool-failure, incomplete, good, timeout, cancelled) — decides *usability*, never *truth*. |
| `engine.ts` | `OrchestratorEngine` — classify → select → execute → evaluate → fallback → verify (reviewer pass) → compose. Bounded by `maxAttempts` + `deadlineMs`; FAST_LOCAL → `status: 'local'`, zero model calls; `localOnly` enforced at execution; honest provenance chain for every decision. `inspect()` (zero model cost), `run()`, `decideText()`. |
| `health.ts` | `ModelHealthService` — per-model failure/success/latency records (cached; scheme for a background check, never pings on every request). |
| `resources.ts` | `probeHardware()` (os + best-effort `nvidia-smi`), `canLoadModel()` (LRU unload candidates, protects active models, memory-cap aware), `resourceState()`. |
| `context.ts` | `estimateTokens()` (≈ chars/4, honest estimate), `budgetContext()` (keeps system + latest message, drops oldest, inserts `[N earlier message(s) omitted…]`), `buildPrompt()`. |
| `composer.ts` | picks the highest-confidence usable attempt, never reveals the switching trail, adds honest low-confidence notes (never percentages). |
| `settings.ts` | `DEFAULT_SETTINGS`: autoSelect on, `localOnly: true`, `allowAutoInstall: false`, fallback + verification on, `maxAttempts: 3`, `deadlineMs: 300_000`. |
| `adapters.ts` | `ModelAdapter` interface + `OllamaAdapter` (HTTP fetch to `/api/chat`, `/api/embeddings`, `/api/tags`, `keep_alive:0` unload, streaming + abort + timeout). |
| `index.ts` | full public surface. |

### Routing guarantees
- FAST_LOCAL/APP_COMMAND requests short-circuit **before** any model work (answered locally, Phase 72).
- A request requiring vision/coding/reasoning/embeddings is routed to a model that is probed capable of it — or to an honest **no-model plan**, never to an incompatible model.
- De-escalation: cheap general requests pick the fast small model (`qwen3:0.6b`-class first), while hard/coding/reasoning requests build capability-first plans with fallback and an optional reviewer.

## Provenance & honesty boundaries
- Every filter/decision pushes a `ProvenanceStep` — the CLI and desktop explain the *why*, with receipts.
- Capabilities come **only** from the probe/catalog; nothing is invented. Confidence is HIGH/MEDIUM/LOW/FAILED — never percentages. `allowAutoInstall` stays false: nothing downloads GBs silently.
- Local-only is enforced by default and at the execution layer — a remote/cloud model is refused under `localOnly`.
- The engine's only I/O is the injected `generate` callback; it has no OS access (security tests assert this).

## Surfaces

### CLI — `byai model …`
- `orchestrate [<text>]` — full decision chain (category → task type → complexity → needs → plan steps → why-provenance); `--run` executes the real pipeline with `OllamaAdapter`.
- New: `models` (AI MODELS registry list: name/READY/roles/approx GB), `roles` (role + fallback order), `health` (health records), `router` (fast-local regression check — NO MODEL rows), `use <model>` (alias of select), `bench` (real inference only when a model is actually running).
- Existing: `status | catalog | install | start | stop | pull | remove | select | test`.

### Desktop Local AI panel
- `LocalOrchestrationView` extended: task profile, complexity, needs, plan steps w/ roles, de-escalation flag, roster (model/role/READY/estGB/vision/embeddings), hardware probe (OS/RAM/GPU), provenance.
- New rows: `ORCHESTRATOR`, `PLAN`, `HARDWARE`; the tooltip carries the roster + hardware diagnostic detail.

## Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p packages/orchestrator` | clean |
| vitest `packages/orchestrator` | **85/85 passed** (12 OLD + 73 new: registry 7, classify 9, select 11, evaluate 6, engine 15, health 4, resources 7, context 5, composer 5, security 4) |
| `npx tsc --noEmit -p cli/tsconfig.json` | clean (pre-existing `labs/mock-device` project-ref errors only) |
| vitest `cli` | 5/5 passed |
| desktop tsc (main/preload/shared/contract) | clean (renderer DOM-lib errors pre-existing; `.test.ts` mock-tuple typing pre-existing) |
| `node scripts/build.mjs --dev` | 3/3 bundles built (main 1226.0 kB, preload 51.5 kB, renderer 734.9 kB) |
| Full regression (orchestrator+router+attachments+desktop) | **228/228 passed** (OLD 155 → NEW 228; grand total with CLI 160 → 233) |

### Real-device evidence
`ollama` was running on this machine with `qwen2.5:0.5b`:
- `byai model models` → `Qwen2.5  READY  qwen2.5:0.5b  ~0.4 GB`
- `byai model orchestrate "Explain how a database index works"` → `Task QUESTION_ANSWERING (complexity LOW)`, `PRIMARY qwen2.5:0.5b`, provenance chain.
- `byai model orchestrate … --run` (real `OllamaAdapter` over HTTP) → real answer, `attempt: qwen2.5:0.5b (PRIMARY) → MEDIUM`, `Result: SUCCESS`.
- `byai model router` → all five sample fast-local requests show `(NO MODEL)`.

## Performance (`bench/bench.ts`)

| Operation | Cost |
| --- | --- |
| `detectModels` (server probe, remote) | ~46 µs |
| `buildRegistry` (5 models) | ~26 µs |
| `classifyRequest` | ~6 µs |
| `selectPlan` (general / vision-routed) | ~8 / ~4 µs |
| `evaluateResponse` | ~1 µs |
| `composeResponse` / `budgetContext` | ~1 / ~2 µs |
| `engine.inspect` (full chain) | ~20 µs |

The decision layer is microseconds; the only real cost is the reachability probe.

## Known limitations (honest)
- **HOT/WARM/COLD warming** and **background model discovery** are designed for but not yet implemented — discovery still runs on demand.
- **Natural-language model management** inside chat (`"use deepseek for this"`) is not routed; use `byai model` commands or the panel.
- The live `OllamaAdapter` was exercised with one real model (`qwen2.5:0.5b`); vision/embedding/PDF paths are verified via mocked tests only.
- Renderer-DOM tsc errors and `labs/mock-device` project-reference errors are pre-existing.
- Android impact: unchanged — Phase 74 runs entirely on the Windows host; the local-first design keeps the Android app on the same local-only policy with no new cloud calls.

## Files
- `packages/orchestrator/src/{types,catalog,detect,policy,registry,classify,select,evaluate,engine,health,resources,context,composer,settings,adapters,index}.ts`
- `packages/orchestrator/src/*.test.ts` (12 files) + `packages/orchestrator/bench/bench.ts`
- `cli/src/commands/model.ts` (new subcommands + engine orchestrate), `cli/src/ui.ts`
- `apps/desktop/src/shared/contract.ts`, `src/main/ipc.ts`, `src/renderer/renderer.ts`
- `PHASE-72-PERFORMANCE-REPORT.md`, `PHASE-73-…REPORT.md` (companion phases)
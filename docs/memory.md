# BY AI Long-Term Memory (`byai teach` / `byai memory`)

Long-term memory stores small facts, preferences, workflows and instructions
that BY AI should recall across sessions. Implemented in `packages/memory` and
verified by unit tests.

## What a memory is

A memory entry has:

- **category** — one of the fixed set below
- **key** — a short identifier (e.g. `deploy cadence`)
- **value** — the remembered content (objects/arrays/strings are fine)
- **confidence** — `HIGH` (1.0), `MEDIUM` (0.7), `LOW` (0.4), or a numeric 0–1
- **importance** — 1–10, used for eviction under pressure
- **project** – optional project scope (`--project my-proj`)
- **expiresAt** — optional auto-forget date (`--expire 14d`)
- **source** — provenance (e.g. `user (byai teach)` or where BY AI learned it)

### Categories

`USER_PREFERENCE`, `PROJECT_FACT`, `WORKFLOW`, `TECHNICAL_FACT`,
`USER_INSTRUCTION`, `DECISION`, `CONTEXT`, `IMPORTANT_EVENT`.

## Teaching

```
byai teach "deploy cadence" "every Friday" --category WORKFLOW --confidence HIGH
byai teach "use tabs" "true" --category USER_PREFERENCE --confidence HIGH --importance 8
byai teach "release notes" "v2 ships Wed" --category IMPORTANT_EVENT --expire 14d --project my-proj
```

`byai teach` shows the exact category/key/value that will be stored and asks
for confirmation in an interactive terminal (non-interactive runs skip the
prompt and store).

## Honest conflict resolution

When a key already exists, `resolveMemoryConflict` decides deterministically
instead of silently overwriting — the decision and reason are returned:

1. **User instructions / preferences always beat learned facts** (the user is
   the authority).
2. Higher numeric confidence wins.
3. At equal confidence, a source-backed record beats an unsourced one.
4. `IMPORTANT_EVENT` outranks transient `CONTEXT`.
5. Otherwise the newest record wins.

## Recall

- `byai memory list` — all entries, newest first, expired pruned
- `byai memory search "friday deploy"` — keyword-ranked hits with an honest
  relevance label (`high`/`medium`/`low`). Memory has no vector index today, so
  the mode is always reported as `keyword` — it never pretends to be semantic.
- `byai memory inspect <key>` / `forget <key>` / `stats` / `clear [category]`

BY AI's agent retrieves memory as **context text only** (top hits, ranked by
relevance, confidence and importance) via `runtime` → `retrieveAgentContext`.
Like knowledge, **memory never grants permission** — it only feeds the prompt.

## Lifecycle

- **Expiry**: expired entries are pruned automatically on `list`/`stats`/
  `search`.
- **Capacity**: over `maxEntriesPerUser` (default 500), eviction removes:
  expired first, then low-importance (oldest-updated) entries, keeping
  `IMPORTANT_EVENT` over `CONTEXT` and high-importance facts.
- **Recency**: `markUsed()` bumps `lastUsedAt`/`updatedAt` when BY AI recalls
  an entry, so frequently-used facts survive eviction.

## Isolation & safety

- Memory is isolated **per user** (`local@by-ai-lab.local` for the CLI).
- Keys that look like secrets (`password`, `token`, `secret`, `api_key`,
  `privatekey`, `auth`, `cookie`…) are **refused** (`SENSITIVE_KEY_REJECTED`).
- Values are passed through `SecretRedactor` before storage (`[REDACTED]`).
- The web API (`/api/memory`) writes through the same service — no bypasses.

## Persistence

- Database **online** → Prisma backend (with the extended columns
  `confidenceLevel`, `importance`, `projectId`, `lastUsedAt`, `expiresAt`).
- Database **offline** → JSON-file backend (`workspace/temp/memory.json`) with
  atomic tmp+rename writes, so `byai teach` persists across processes.
- Tests use the in-memory backend.
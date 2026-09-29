# BY AI Knowledge Engine (`byai learn` / `byai knowledge`)

The knowledge engine lets BY AI learn from real files, folders, URLs and whole
projects, then retrieve that knowledge when answering or acting. Everything
here is implemented in `packages/knowledge` and verified by unit tests.

## What "knowledge" is

A **source** is one imported document (file, URL, or project map). Each source
is split into **chunks** (with line ranges, a detected header, and a code
language tag when applicable). A source belongs to an optional **collection**
(a folder/label you choose: `--collection docs`).

## What you can learn

| Command | What it does |
|---|---|
| `byai learn ./file.md` | import one supported file |
| `byai learn dir ./folder --collection docs` | recursively import a folder |
| `byai learn https://example.com/api-docs` | download + import one URL (no crawling) |
| `byai project index ./repo` | build a project knowledge map (files, symbols, entry points) and store it as a source |

Supported file types: text/markdown, JSON/YAML/TOML/XML/HTML/CSV, source code
(JS/TS/Python/Rust/Go/Java/C/C++/Ruby/PHP/SQL/Shell/…), PDF (best-effort) and
DOCX (unpacked from its ZIP container with a minimal parser — no external zip
library is used).

## Honest search modes

Search never pretends. It reports exactly which mode was used:

- **`vector`** — real embeddings. Runs only when an embedding provider is
  configured (`AI_EMBEDDING_MODEL` in `.env`) *and* `rebuildEmbeddings()` has
  been run/imported with it. `byai doctor` shows `knowledge-vector`.
- **`keyword`** — term-overlap scoring over chunks. Always available, no API
  needed. If embeddings are missing, search honestly prints
  `KEYWORD (embeddings unavailable — keyword fallback)`.

Relevance tiers (reported per hit): `high ≥ 35`, `medium ≥ 15`, else `low`.
Results are deduplicated per source so one long document cannot crowd out
others, and a token budget caps how much context an agent receives.

## Retrieval is read-only context

Retrieved knowledge is injected into the agent prompt as **text context only**
(`runtime/src/runtime.ts` → `retrieveAgentContext`). It never grants
permission, never approves a tool, never executes code. See
`docs/knowledge-security.md`.

## Managing knowledge

- `byai knowledge list | status | collections`
- `byai knowledge search "how does login work"` (prints mode + report)
- `byai knowledge inspect <name|id>` — full source incl. chunks
- `byai knowledge remove <name>` / `refresh <name|id>` / `rebuild`

`rebuild` re-embeds chunks that have no embedding once you configure an
embedding model. If no provider is set it says so honestly.

## Deduplication & refresh

Identical re-imports (same content hash + name + collection) fold into **one**
source and the existing record is marked `UPDATED`. `refresh` re-reads a file /
re-fetches a URL; if content changed, a new source is stored (old one is kept
for history).

## Persistence

- Database **online** → `packages/database` Prisma backend
  (`KnowledgeSource`/`KnowledgeChunk` tables).
- Database **offline** → JSON-file backend next to the runtime state file
  (`workspace/temp/knowledge.json`), so `byai learn` survives restarts.
- Tests use the in-memory backend.

## Privacy & security (short version)

- Everything imported is passed through `SecretRedactor` — values matching API
  key / password / connection-string patterns are replaced with `[REDACTED]`
  before storage. `byai knowledge inspect` shows `redacted: true` when it
  happened.
- `byai learn dir` skips `.env*`, keystores, private keys, `node_modules`,
  build output and anything in `.gitignore`/`.byaiignore`.
- URL imports block private/loopback hosts (SSRF guard) and honour
  `robots.txt`. See `docs/knowledge-security.md`.
# BY AI Privacy & Security Posture — what the code actually does

This documents the real privacy/security behaviour of BY AI's knowledge and
memory layers. Every claim here is implemented and covered by unit tests
(`packages/knowledge/src/phase7.test.ts`, `packages/memory/src/phase7.test.ts`,
`packages/security/src/security.test.ts`).

## Memory

- **Sensitive keys are refused at the service boundary.** A memory whose key
  matches `token|secret|password|apikey|api_key|key|privatekey|auth|cookie`
  throws `SENSITIVE_KEY_REJECTED` — it is never stored.
- **Values are redacted before storage.** Every value passes through
  `SecretRedactor` (API-key formats, `Bearer …`, `key: value` pairs, private
  key blocks, `postgres://`/`mongodb://`/`mysql://` connection strings,
  `*.env`-style assignments like `AI_API_KEY=…`). Redaction applies to nested
  objects and arrays too.
- **User isolation.** Memory records are scoped to a user id; listing and
  searching one user never exposes another user's entries.
- **Conflict resolution is transparent.** Overwrites never happen silently —
  the decision (`existing`/`incoming`) and reason are returned (see
  `docs/memory.md`).

## Knowledge

- **Redaction at import.** Every imported document is redacted with
  `SecretRedactor.redactString` before chunking/storing. The record keeps a
  boolean `redacted` flag so `byai knowledge inspect` can show when a document
  was sanitised. Example covered by a test: `password: hunter2` and
  `postgresql://admin:hunter2@…` never reach storage (they become `[REDACTED]`).
- **Directory imports skip secrets by construction.** `walkDirectory` applies
  built-in excludes that cannot be overridden: `.git/`, `node_modules/`,
  build output, lockfiles, and secret-like files (`.env*`, `*.pem`, `*.key`,
  `id_rsa`, credentials, anything matching `/secret/i`). `.gitignore` and
  `.byaiignore` are honoured at every level. Covered by tests.
- **URL imports are guarded.** `validateUrl` rejects non-http(s) schemes and
  private/loopback/link-local hosts (`127.*`, `localhost`, `10.*`,
  `192.168.*`, `169.254.*`, `172.16–31.*`, `::1`, `.local`, `.internal`) —
  SSRF protection. `robots.txt` is consulted and disallowed paths are refused.
  Timeout (10s) and size (2 MB) caps apply. Covered by tests.
- **No code execution on ingest.** Code symbols are extracted with plain regex
  (`scanCodeSymbolsSafely`) — a best-effort name map, never a parser, never an
  execution of the imported file. DOCX/PDF extraction only decompresses and
  strips markup; it does not run scripts inside documents.

## Isolation boundaries (the important part)

Knowledge and memory are **context-in, nothing out**. `retrieveAgentContext`
(runtime) injects retrieved text into the agent's prompt under a token budget.

- Retrieval **never grants permission**, never approves a tool call, and never
  changes the user's approval policy.
- The agent's `tools`/`terminal`/filesystem actions still require approval per
  the existing `PermissionService`/`MemoryApprovalService` gates.
- A document you teach BY AI can influence *what it says*, but never *what it
  is allowed to do*.

## Storage

- Database online → Prisma tables (Postgres). Column additions are additive
  (`status`, `hash`, `sizeBytes`, `confidenceLevel`, `importance`, …) — no
  destructive migration.
- Database offline → JSON files under `workspace/temp/` (`.json`), written
  atomically (tmp + rename) so a crash cannot corrupt them. These files may
  contain redacted knowledge/memory; treat them like the rest of the workspace.

## Config & observability

- `byai config` never prints the raw API key; `byai doctor` reports
  configured/unconfigured without dumping secrets.
- Doctor checks: `knowledge`, `knowledge-vector` (embeddings status),
  `knowledge-keyword`, `embeddings`, `memory` — each reports honestly with
  `OK`/`WARN` and a reason.

## Known honest limits

- Redaction matches known high-signal patterns. A bespoke secret that matches
  no pattern (e.g. a random 8-char code inside ordinary prose) will not be
  detected. This is stated plainly rather than over-claimed.
- PDF text extraction is best-effort (FlateDecode + `Tj`/`TJ` operators);
  scanned/image PDFs produce no text and are reported as `PDF_EMPTY` — nothing
  is silently ingested empty.
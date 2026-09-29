# Knowledge Security — threat model and controls

This is the design document for the security controls around knowledge
ingestion and retrieval in BY AI (`packages/knowledge`, `runtime`).

## Trust boundaries

```
Untrusted (internet / files) ──▶ ingest guards ──▶ redaction ──▶ storage
storage ──▶ retrieval ──▶ agent prompt (context ONLY) ──▶ still gated by approvals
```

There are two boundary crossings: **ingest** (external content enters the
store) and **retrieval → action** (stored content influences what the agent
does). Controls exist at both.

## 1. Ingest controls

### URL fetching (SSRF)
- Only `http`/`https`; everything else is `UNSUPPORTED_PROTOCOL`.
- Blocked host patterns (RFC-1918, loopback, link-local, ULA, `.local`,
  `.internal`, `localhost`): `127.*`, `0.0.0.0`, `10.*`, `192.168.*`,
  `169.254.*`, `172.16–31.*`, `100.64–127.*`, `::1`, `.local`, `.internal`.
- Blocking happens on the **hostname before any fetch** (`validateUrl`).
- `robots.txt` is fetched first; disallowed paths are refused
  (`ROBOTS_DISALLOWED`). Unavailable robots => fetched, with a note.
- Caps: 10 s timeout, 2 MB downloaded bytes (truncation is reported).
- HTTP errors and malformed URLs become structured errors, never partial
  content silently.

### Directory walking
- Built-in excludes (never overridable): `.git`, `.hg`, `.svn`,
  `node_modules`, build output, lockfiles.
- Secret-like file patterns skipped by name: `.env*`, `*.pem`, `*.key`,
  `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.p8`, `id_rsa`, `id_ed25519`,
  `.htpasswd`, `.npmrc`, anything matching `credential`/`secret` in the path
  (case-insensitive). This is defense-in-depth on top of content redaction.
- `.gitignore` and `.byaiignore` are honoured at every directory level.
- Caps: 200 files per walk, 512 KB per file (defaults).

### Document parsing
- No external zip library: DOCX uses a hand-rolled central-directory parser
  that **inflates specific `word/*.xml` entries only** — Zip-slip is
  impossible by construction because no entry is ever written to disk.
- PDF extraction decompresses `FlateDecode` streams and reads
  `Tj`/`TJ`/`'`/`"` operators — the file is never executed.
- Ingested **content is never executed**: code symbol extraction is regex
  only, and any unsupported/empty extraction raises an honest error.

### Content redaction
- `SecretRedactor.redactString` runs on every imported document **before**
  chunking/storage. Patterns include API-key formats (`sk-…`, `sk_live_`,
  `pk-…`), `Bearer …`, `key/value` assignments
  (`password:`, `token=`, `apikey:`, `secret:`, …), PEM/OpenSSH private-key
  blocks, and Postgres/Mongo/MySQL connection strings
  (`postgresql://user:pass@host/db`).

## 2. Retrieval controls

- Retrieval (`knowledge.searchDetailed`, `memory.searchRanked` in runtime
  `retrieveAgentContext`) injects **text context only**.
- Retrieval never: grants permission, approves a tool, changes policy, or runs
  commands. Those remain behind `PermissionService` /
  `MemoryApprovalService`/`classifyCommand` gates.
- Token budget caps context injected (default 8000 tokens for knowledge, 5
  chunks; 8 memory hits) so a poisoned or huge store cannot flood the prompt.

## 3. Remediation ergonomics

- `byai knowledge remove <name>` deletes a source.
- `byai knowledge refresh` re-reads a file/URL (newer copy replaces/extends).
- `byai memory forget <key>` deletes a memory.
- `byai memory clear [category]` clears a user's memory.

## In-scope vs not-in-scope

| In scope | Not in scope today |
|---|---|
| SSRF, robots, size/time caps, redaction, secret-file skip, no-code-exec, context-only retrieval, per-user isolation, honest reports | TLS cert pinning, crawling de-dup across sites, malicious-document sandboxing (PDF/DOCX parser hardening), vector-index encryption at rest |

All in-scope claims are exercised by `phase7.test.ts` (knowledge + memory) and
`security.test.ts`.
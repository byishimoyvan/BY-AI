# Phase 8 Report — BY AI Real PC Control + Authorized Devices + Network

Status: **DONE (verified)** — real local PC inspection and approval-gated
management (processes, services, system, firewall, controlled terminal),
authorized-device registry with a strict discover → pair → authorize lifecycle,
approval-gated remote commands/files against a clearly-labeled DEMO/MOCK lab
device, network inspection with BY HOMIE port-3000 protection, redacted audit
log, and full test/typecheck/build/lint passes. Live AI acceptance remains
blocked only by the OpenAI credit balance (inherited from Phase 6). Nothing in
this report claims a test passed that was not actually run.

---

## 1. Checklist

| # | Requirement | Status | Evidence |
|---|-------------|--------|----------|
| 1 | Inspect CPU/memory/disk/uptime | ✅ | `byai system info` / `resources` → `SystemInfoService` via PowerShell CIM; live-verified (real uptime, CPU `Intel(R) Core(TM) 7 240H`, CIM field bug found+fixed) |
| 2 | List/discover active ports + process names | ✅ | `byai network ports` / `network port <n>` → `NetworkInfoService.listeningPorts()` (live-verified: port 3000 flagged BY HOMIE) |
| 3 | Inspect/terminate processes (own pid safeguarded) | ✅ | `byai process inspect <pid>` live works; stop = HIGH preview + approval; refuses BY AI own pid (tested); never kills itself |
| 4 | Manage services | ✅ | `byai services list/inspect/start/stop/restart`; state-change = MEDIUM approval |
| 5 | Managed sleeps + typed shutdown/restart | ✅ | sleep/hibernate LOW; shutdown/restart CRITICAL typed confirm; never auto-run |
| 6 | Network interfaces + environment groups | ✅ | `byai network interfaces`, `network environments`/`env-create`; `NetworkEnvironment` persisted under `networks` |
| 7 | `localhost:3000` untouched (BY HOMIE) | ✅ | probe-only; action `NOT_TOUCHED`; `byHomie` flag; live-verified YES on real listener |
| 8 | No covert control (no silent agent/capture/AV mute) | ✅ | `agent prepare` explicit-confirmed instructions only; surveillance caps need typed `GRANT` (tested) |
| 9 | Mock device discovery | ✅ | `byai devices discover --mock` → `DISCOVERED`, clearly DEMO/MOCK (live-verified) |
| 10 | Device lifecycle DISCOVERED→PENDING→AUTHORIZED | ✅ | `discover`/`pair`/`authorize` with confirmations; revoke/block/forget enforced in code+tests |
| 11 | Authorization = capability grant | ✅ | default safe set only; `TERMINAL_EXECUTE` opt-in; unauthored action → `lacks capability` (live-verified) |
| 12 | Approved mock command execution | ✅ | `RemoteCommandService` gate → approved demo via test decision-maker; CLI non-TTY rejects cleanly (safe, tested both ways) |
| 13 | Revoked device blocks all actions | ✅ | `DEVICE_NOT_AUTHORIZED`; live-revoked device refused re-auth until re-pair (strict) |
| 14 | Remote files (read auto, write gated, delete CRITICAL) | ✅ | `byai devices files ls/read/write/delete`; connector in-process; live read worked |
| 15 | Remote assist sessions with TTL | ✅ | REQUESTED→APPROVED→ACTIVE→ENDED, 30-min auto-expire, authorized-device only (API tested) |
| 16 | Network scan BLOCKED by policy | ✅ | `NETWORK.scan` BLOCKED; ping single validated host only (tested) |
| 17 | Risk policy centralization | ✅ | one `RiskAssessment` table; BLOCKED fails closed; unknown ⇒ BLOCKED (tested) |
| 18 | Approval service shared | ✅ | `byai security approvals list` shows pending decisions across terminal/remote files/commands |
| 19 | Audit + redaction | ✅ | `byai audit list` live shows discover/pair/authorize/revoke/exec/files with approval+result; secrets redacted before storage (tested) |
| 20 | Doctor checks Phase 8 | ✅ | doctor now checks local-control, network-interfaces, devices, risk-policy, audit |
| 21 | Web bridge keeps compiling | ✅ | root `tsc --noEmit` = 0; `npm run build` green (web app rebuilt) |
| 22 | Tests added | ✅ | `runtime/src/device/phase8.test.ts` (24) — risk, lifecycle, mock exec approvals, redaction, assist, port-3000 |
| 23 | Docs | ✅ | `docs/local-control.md`, `docs/devices.md`, `docs/network.md`, `docs/device-security.md`, `docs/remote-assist.md` |

---

## 2. What was actually executed this session

- `npx tsc --noEmit` → **0 errors**
- `npx vitest run` → **18 files / 159 tests passed** (was 17/135 at Phase 7 end)
- `npm run build` → **green** (all workspaces incl. Next.js web app)
- `npm run lint` → **0 errors** (47 pre-existing `any` warnings, none fatal)
- **Live acceptance (real machine, no AI calls)**:
  - `byai system info` → real OS/host/uptime/boot/CPU/timezone; **found + fixed**
    blank architecture + `0 GB` memory (CIM field bug: `TotalPhysicalMemory` is on
    Win32_ComputerSystem, not Win32_OperatingSystem)
  - `byai process inspect 4` → System pid 4 inspected
  - `byai network ports` → real listening ports; **port 3000 flagged `byHomie
    YES`** (actual live `node` listener) + "Port 3000 is protected by BY HOMIE"
  - `byai devices discover --mock` → DEMO/MOCK registered
  - `byai devices pair` → PENDING_AUTHORIZATION
  - `byai devices authorize` → AUTHORIZED (v1), safe capability set
  - `byai devices revoke` → revoked; re-authorize refused ("must be pending") —
    strict lifecycle, then `forget` + fresh discover/pair/authorize with
    `TERMINAL_EXECUTE`
  - `byai devices health` → HEALTHY (clearly labeled simulated)
  - `byai devices exec "get-process"` → passed capability gate, then cleanly
    **REJECTED** because no interactive terminal (non-TTY safe guard) — audited
  - `byai devices files read README.txt` → mock file content (SAFE, auto)
  - `byai audit list` → discover/pair/authorize/revoke/exec/files all recorded
    with approval + result; fixed misleading `risk` table header → `arguments`

### New tests added this session
| File | Coverage |
|------|----------|
| `runtime/src/device/phase8.test.ts` (24) | risk table (SAFE pass, BLOCKED fail, LOW/MEDIUM/HIGH/CRITICAL thresholds, unknown ⇒ BLOCKED, network scan BLOCKED); registry lifecycle (discover→pair→authorize→revoke→block→remove, expired pending, not-authorized); remote exec (blocked command refused+audited, auto-approve SAFE local, local control needs approval, unauthorized/revoked), remote files read/write/delete approval + audit, redaction in audit, BY HOMIE port-3000 flag + probe action, assist lifecycle + TTL expiry + revoked-device refusal |

- Full-suite rerun: 159/159 in one sequential pass (a parallel load once caused 5
  executor spawn tests to fail; re-run in isolation 10/10 — environment flake,
  not a code regression).

---

## 3. Files created/modified this session

**Phase 8 runtime (`runtime/src/system`)**
| File | Change |
|------|--------|
| `types.ts` | `OsInfo`, `ProcessInfo`, `ServiceState`, `ProcessState`, `DiskUsage`, `MemoryInfo`, `CpuInfo`, `NetworkInterfaceInfo`, `ListeningPort`, `NetworkConnection`, `PingResult`, `CpuTimes` |
| `powershell.ts` | `PowerShellService` (safe process spawn, `fields()`, `rows()`) |
| `system-info.ts` | `SystemInfoService` (CIM); **fixed** arch + physical-memory fields |
| `processes.ts` | `ProcessService` (list/inspect/terminate/preview, own-pid guard) |
| `services.ts` | `ServiceService` (list/inspect/start/stop/restart + preview) |
| `disks.ts` | `DiskService` (list/listUsage) |
| `memory-cpu.ts` | snapshot load/memory/disk with `deltaCpuTimes` for real %CPU |
| `network-info.ts` | network info + listening ports + connections + `detectPeerOnPort`, `byHomie` flag |
| `environment.ts` / `windows.ts` / `index.ts` | env defaults, Windows helpers, exports |

**Phase 8 runtime (`runtime/src/device`)**
| File | Change |
|------|--------|
| `device-types.ts` | `DeviceState`, `DeviceCapability`, `DeviceRecord`, `DeviceError`, `RemoteCommandOutcome`, `RemoteFile*`, `AssistSession`, `AuditEntryKind` |
| `device-registry.ts` | `DeviceRegistry` (state key `devices.v2`; discover/pair/authorize/revoke/block/remove, `assertExecutable`, capabilities, environments) |
| `risk.ts` | `RiskAssessment` central table + `BLOCKED` failed-closed |
| `connector.ts` / `local-connector.ts` | `DeviceConnector` contract + `LocalDeviceConnector` |
| `remote-services.ts` | `RemoteCommandService` (capability gate → classify → risk+approval → connector), `RemoteFileService` |
| `remote-assist.ts` | `RemoteAssistManager` (lifecycle + 30-min TTL, audit) |
| `index.ts` | exports incl. capability sets + `DeviceRegistryError` |

**Wiring**
| File | Change |
|------|--------|
| `runtime/src/audit.ts` | `ActivityAuditLog` (state key `audit.log`, 500 cap, redaction) |
| `runtime/src/runtime.ts` | field wiring, `CreateSystemContext`, status, doctor Phase 8 checks, `terminalFor`, `registerDeviceConnector`, `detectPeerOnPort`, `deviceSummary` |
| `runtime/src/index.ts` | added system/audit/device exports |

**CLI**
| File | Change |
|------|--------|
| `cli/src/commands/system.ts` | **NEW** — info/resources/power + typed shutdown/restart |
| `cli/src/commands/services.ts` | **NEW** — list/inspect/start/stop/restart |
| `cli/src/commands/network.ts` | **NEW** — info/interfaces/ports(`port <n>`)/connections/ping/environments |
| `cli/src/commands/audit.ts` | **NEW** — list/clear |
| `cli/src/commands/devices.ts` | full rewrite — list/discover(`--mock`)/pair/authorize/revoke/block/inspect/health/**connect**/exec/files/agent/assist/forget/unpair |
| `cli/src/commands/processes.ts` | rewrite — list/inspect/stop with preview+approval+audit |
| `cli/src/commands/security.ts` | firewall + approvals |
| `cli/src/commands/terminal.ts` | `--shell powershell\|cmd\|default` |
| `cli/src/index.ts` | wiring + help |

**Lab**
| File | Change |
|------|--------|
| `labs/mock-device/` | **NEW** — `MockDeviceConnector` (DEMO/MOCK, simulated, in-memory) |

**Tests/docs**
| File | Change |
|------|--------|
| `runtime/src/device/phase8.test.ts` | **NEW** — 24 tests |
| `docs/{local-control,devices,network,device-security,remote-assist}.md` | **NEW** |
| `docs/external-ai-tools.md` | freebuff global tool install (research + verify + document) |

---

## 4. Data model / persistence

| State key | Contents |
|-----------|----------|
| `devices.v2` | `DeviceRecord[]` — state, capabilities, environment, timestamps, transport/metadata (JSON-file backend offline) |
| `networks` | `NetworkEnvironment[]` (+ `default` bootstrapped) |
| `audit.log` | `ActivityAuditEntry[]`, capped 500, redacted, cursor-persisted |
| `assist.sessions` | `AssistSession[]` — lifecycle + TTL (expired on load) |

Legacy `devices` (Phase 1/2 pairing map) is kept read-only for compatibility and
reported separately in `byai devices list`. No destructive migration.

---

## 5. New commands this session

```
byai system info | resources | power | shutdown | restart | sleep | hibernate
byai processes list | inspect <pid|name> | stop <pid>
byai process <list|inspect|stop>              (alias)
byai services list | inspect <name> | start|stop|restart <name>
byai service <...>                            (alias)
byai network info | interfaces | ports [show-unbound] | port <n> | connections | ping <host>
byai network environments | env-create "<name>" [--description "..."]
byai devices list | discover [--mock|--name N --host H] | pair <id> | authorize <id> [--capabilities A,B]
      | revoke <id> [--reason R] | block <id> [--reason R] | inspect <id> | health <id>
      | connect <id> | exec <id> "<cmd>" [--cwd D] | files <id> ls|read|write|delete
      | agent prepare | assist list|request|approve|start|end <id> | forget <id> | unpair <id>
byai audit list | clear
byai terminal [--shell powershell|cmd|default]
byai security scan | firewall | approvals
```

---

## 6. Environment variables

No new variables. Phase 6 `AI_API_KEY`/`AI_MODEL` remain (still unused for
cloud calls until credits return). Phase 8 works entirely local/offline.

---

## 7. Known limitations / honest gaps

- **Live AI acceptance still blocked** on OpenAI credit balance
  (`credit_balance_exhausted`, Phase 6). All Phase 8 mechanics verified with a
  real machine and the in-memory DEMO/MOCK connector.
- **Remote transports are process-scoped**: a CLI process attaches the mock
  connector on demand (`connect` / auto-attach for DEMO/MOCK); real remote
  connectors must be injected by a long-lived runtime owner (daemon/IPC) —
  no daemon ships in this phase, so no real *remote* device runs yet. Capability
  gating/approval/audit for such runs is what the 24 tests exercise.
- **CLI approval requires a TTY**: piped/scripted execution cannot approve
  (rejected + audited). This is deliberate (unsafe-driver guard), not a gap.
  The interactive approval success path is covered by tests.
- `process inspect` may show 0 MB / unknown for system pid 4 (kernel memory not
  measurable via Win32_Process) — reported truthfully as empty, never guessed.
- CIM results come from the local machine; fields that fail are left
  `undefined`/empty rather than fabricated (e.g. blank architecture showed up
  as `x64` fallback after the field fix).
- No network interface modification (read-only by design); `NETWORK.scan`
  permanently BLOCKED.

---

## 8. Exact verification commands

```powershell
npx tsc --noEmit                    # 0 errors
npx vitest run                      # 18 files / 159 tests
npm run build                       # green (all workspaces)
npm run lint                        # 0 errors (47 pre-existing any-warnings)

# live read-only + mock (non-destructive)
node node_modules/tsx/dist/cli.mjs cli/src/index.ts system info
node node_modules/tsx/dist/cli.mjs cli/src/index.ts process inspect 4
node node_modules/tsx/dist/cli.mjs cli/src/index.ts network ports        # port 3000 byHomie YES
# mock flow (each confirm answers the interactive prompt)
echo y | node ... devices discover --mock
echo y | node ... devices pair <id>
echo y | node ... devices authorize <id> --capabilities ...TERMINAL_EXECUTE
node ... devices health <id> && node ... devices files <id> read README.txt
node ... devices exec <id> "get-process"        # non-TTY -> REJECTED (safe)
node ... audit list
```

Note: `npm run lint` and `npx vitest run` should be run sequentially (not
parallel) on this machine — running the full executor spawn suite under load
made 5 spawn-based tests flake; isolated rerun passed 10/10.

---

## 9. What is needed to finish

- **Credits** on the OpenAI account, then the Phase 6 acceptance line (§7 of
  the Phase 7 report) plus any Phase 8 veto-line (`byai run` asking to sniff the
  network/access port 3000 must be refused). Local Phase 8 work is complete and
  independently verified.
- Optional follow-ups: a long-lived device daemon to host real remote
  connectors; web `/api/network/devices|environments` backed by the Phase 8
  registry (already present as routes); `devices authorized` output columns in
  the audit rendering; a PS `Get-Process` capacity for `process stop --force`.
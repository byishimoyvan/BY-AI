# BY AI — Phase 8 Continuation Summary

Reload this into opencode to continue the Phase 8 work. Everything below is the
state of the conversation as of the last session (**Phase 8 DONE + verified** —
see `PHASE-8-REPORT.md`). Keep this doc current if more work is added.

---

## Objective
- **Phase 8 of BY AI LAB** (`C:\Users\Lenovo\Desktop\BY AI`): REAL PC CONTROL + AUTHORIZED DEVICES + NETWORK MANAGEMENT — local PC inspection/management, authorized device discovery/pairing/inventory/health, approved remote commands/files, service/process/network management, security-aware approval + audit, local-first/offline-capable. Extend the Phase 1–7 base; do NOT rebuild.

## Important Details
- **No Phase 8 spec file exists on disk** (`grep phase.8` returned nothing) — the 60-point spec must be reconstructed from the prior summary; acceptance = §53 (local info, process list, network info, port inspection, port 3000 untouched, mock pair/authorize, unauthorized rejected, approved mock command works, revoked blocked, audit log, redaction), §54 (real-test read-only built-ins), §55 (port-3000 safety), §57 (doctor checks).
- **BY HOMIE protection**: `localhost:3000` never stopped/modified/claimed; report-only. `runtime.detectPeerOnPort(port)` probes it; `NetworkInfoService.listeningPorts()` marks port 3000 `byHomie`.
- **No covert control**: no silent agent install, persistence, credential/screen/camera/mic capture, AV/firewall disable, hidden accounts — all BLOCKED.
- Device lifecycle: `DISCOVERED -> PENDING_AUTHORIZATION (pair) -> AUTHORIZED (explicit authorize)`; `REVOKED`/`BLOCKED`/`OFFLINE` block actions; discovery ≠ authorization. Authorize requires a PENDING device (`DEVICE_NOT_PAIRED` otherwise). `pair()` allows re-pair of REVOKED/OFFLINE. Sensitive caps (`SCREEN_CAPTURE/AUDIO/CAMERA`) require typing `GRANT`.
- Risk policy centralized in `RiskAssessment` (SAFE auto / LOW policy / MEDIUM+HIGH approval / CRITICAL typed confirm / BLOCKED); table in `friend_risk.ts` mapped per `domain.action` with permission keys.
- RemoteCommandService gate order: `assertExecutable(deviceId,'TERMINAL_EXECUTE')` -> `classifyCommand` (BLOCKED refused + audited) -> risk + ApprovalService -> connector -> redacted audit. SAFE commands on `kind==='computer'` auto-approve; remote/mock always need approval. Files: FILES_READ auto (LOW), FILES_WRITE approval, delete CRITICAL.
- `classifyCommand(command, shellKind)` exported from `@by-ai-lab/security` (used by CLI terminal).
- Network management implemented as `runtime/src/system/NetworkInfoService` (NOT `services/network`, which stays a 9-line stub; `packages/tools/src/network-tools.ts` still returns "Network tools are not enabled.").
- State keys added: `devices.v2`, `networks` (registry), `audit.log` (audit), `assist.sessions` — separate from legacy `devices` (DeviceManager).
- Key type field names (for CLI correctness): `AuditEntry` uses `timestamp` (not `at`); `OsInfo` has `os/version/arch/hostname/user/bootTime/uptimeSeconds/...`; `ProcessRecord` = `pid/name/cpuSeconds/memoryMB/path/sessionName/startedAt`; `ServiceRecord` = `name/displayName/status/startType/account`; `NetworkInterfaceInfo` = `name/status/interfaceType/mac/ipv4/ipv6/speedMbps`; `NetworkConnection` = `localAddress/localPort/remoteAddress/remotePort/state/pid/processName`; `ListeningPort` = `port/address/pid/processName/byHomie`; `PingResult` = `host/ok/sent/received/lossPercent/roundTripMs/error`; `NetworkEnvironment` = `id/name/description?/authorizationStatus/createdAt/updatedAt`; `DeviceRecordV2` = `id/name/kind/host/state/capabilities/owner/environment/...`.
- `DeviceRegistry.createEnvironment(input:{name,description?})` (id auto-generated). `remote.execute(deviceId, input, decide)` takes the decisionMaker as a parameter. `runtime.terminalFor(shell: ShellKind)` builds a ControlledTerminal for a chosen shell.
- CLI executes via `node node_modules/tsx/dist/cli.mjs cli/src/index.ts <args>`; CLI has NO build script (only test), so cross-folder imports (labs) are fine at runtime; root `npx tsc --noEmit` covers all `.ts` (paths map `@by-ai-lab/*`). vitest.config includes `packages/**/*.test.ts`, `apps/**/*.test.ts`, `services/**/*.test.ts`, `cli/**/*.test.ts`, `runtime/**/*.test.ts`; globals true.
- `runtime/` and `cli/` tsconfigs are composite CJS. Runtime SysInfoService: `runtime.system.{info,ps,processes,services,disks,cpu,memory,network,environment,windows}` + `resources()`. Audit: `runtime.audit.{record,list,clear}`; record input = `Omit<AuditEntry,'id'|'timestamp'>`.
- Default local device id `'local-computer'`; default env id `'default'`; `runtime.deviceRegistry.list(false)` excludes local; `assertExecutable` throws `DeviceError` (aliased `DeviceRegistryError` in runtime index; device-manager's legacy `DeviceError` is separate).

## Work State

### Completed
- **Phase 7 fully verified** (knowledge + memory + JSON backends + CLI + doctor + PHASE-7-REPORT.md; 29 new tests; lint clean). Baseline typecheck green.
- **Phase 8 inspection finished** (read runtime/cli/executor/security/tools/agent/schema/package tsconfigs/vitest).
- **runtime/src/system module built** (executor-backed, read-only; stop/start are mutating and gated): `types.ts`, `powershell.ts`, `system-info.ts`, `processes.ts`, `services.ts`, `disks.ts`, `memory-cpu.ts`, `network-info.ts` (port 3000 byHomie), `environment.ts` (SecretRedactor), `windows.ts` (firewall profiles/state, AV, hotfixes, domain), `index.ts` (SystemServices facade + resources()).
- **runtime/src/device layer built**: `device-types.ts`, `device-registry.ts` (DeviceRegistry + DeviceError + normalizeCapabilities), `risk.ts` (RiskAssessment + full policy table), `connector.ts` (interfaces + DeviceConnectorMap), `local-connector.ts` (WorkspacePolicy-confined), `remote-services.ts` (RemoteCommandService + RemoteFileService), `remote-assist.ts` (RemoteAssistManager, 30-min TTL, auto-expire, session lifecycle), `index.ts`.
- **runtime/src/audit.ts built** (ActivityAuditLog, state 'audit.log', max 500, redacted).
- **runtime.ts wired**: imports, class fields (system/audit/deviceRegistry/risk/remote/remoteFiles/assist/connectors), `create()` construction, `registerDeviceConnector(deviceId, connector)`, `detectPeerOnPort` restored, `terminalFor(shell)`, status() extended with control/audit/devices/environments components; doctor() extended with local-control/network-interfaces/devices/risk-policy/audit checks; `deviceSummary(devices)` helper added.
- **runtime/src/index.ts exports added** for system, audit, device (incl. `SENSITIVE_CAPABILITIES`, `DEVICE_CAPABILITIES`, `DEFAULT_AUTHORIZED_CAPABILITIES`; `DeviceRegistryError` alias).
- **Root typecheck WAS GREEN** after the runtime work, BEFORE the CLI edits; the CLI edits produced a few compile errors (network.ts: `NetworkEnvironment.label`/`kind` → `name`/`authorizationStatus`, `PingResult.ttl` → no ttl, `roundTripMs` optional), all fixed; a `network port <n>` single-port case was added. **Final `npx tsc --noEmit` EXIT 0**.
- **CLI commands created**: `system.ts` (info/resources/power + shutdown/restart/sleep/hibernate with CRITICAL typed confirm), `services.ts` (list/inspect/start/stop/restart, MEDIUM approval preview), `network.ts` (info/interfaces/ports/connections/ping + environments/env-create), `audit.ts` (list/clear).
- **processes.ts rewritten** (list shows BY AI-owned + top system processes; inspect <pid|name>; stop <pid> with preview + approval + audit, refuses own pid).
- **security.ts** gained `firewall` (read-only profiles/state).
- **terminal.ts** gained `--shell powershell|cmd|default`.
- **cli/src/index.ts** wired: `process`, `services`/`service`, `network`/`net`, `audit`, `system` cases (imports added).
- **labs/mock-device** created: `package.json`, `README.md`, `src/mock-device.ts` (MockDeviceConnector implementing DeviceConnector — clearly DEMO/MOCK, canned strings only), `src/index.ts`.
- **cli/src/commands/devices.ts rewritten** (large): list (registry + legacy + envs + transport), discover (--mock or --name/--host), pair, authorize (--capabilities, typed GRANT for sensitive), revoke, block, inspect, health, exec (DECISIONMAKER prompted via confirm, non-TTY auto-rejects), files ls/read/write/delete, agent on/off/prepare, assist list/request/approve/start/end, forget/remove, legacy unpair. Imports MockDeviceConnector from `../../../labs/mock-device/src/index`.

### Done this session (all verified live + covered by tests)
- `npm run lint` green: 0 errors (fixed unused `confirm` import in network.ts, `DeviceState` import in device-registry.ts; the `auditBlocked` private method is NOT lint-flagged, left as-is). `npx tsc --noEmit` EXIT 0 throughout.
- **Phase 8 tests**: `runtime/src/device/phase8.test.ts` (24 tests: risk table incl. BLOCKED-fails-closed + network-scan BLOCKED; registry lifecycle incl. expired pending; remote exec blocked/auto/local/approval/authorization; remote files + remote assist lifecycle/TTL; audit redaction; port-3000 byHomie + probe action).
- **Full suite**: `npx vitest run` → **18 files / 159 tests passed** (one parallel-load flake in executor spawn tests — sequential run is authoritative, 10/10 isolated). `npm run build` green. `npm run lint` 0 errors.
- **system-info fix**: physical memory now read from `Win32_ComputerSystem.TotalPhysicalMemory` (was wrongly on `Win32_OperatingSystem` → showed `0 GB`) and arch falls back to `os.arch()` when CIM is blank.
- **devices.ts additions**: `devices connect <id>` (attach transport) + `ensureMockConnector` auto-attaches the DEMO/MOCK connector for health/exec/files on mock devices (process-scoped: transports do not persist across CLI processes, real transports are injected by a runtime owner/daemon).
- **audit.ts**: table header column `risk` → `arguments` (it was rendering the redacted args JSON under a misleading header).
- **Live smoke** (no AI calls, non-destructive): `system info` (real OS/uptime/CPU, arch x64 + 7.7 GB after fix), `process inspect 4`, `network ports` (port 3000 `byHomie YES` against a real `node` listener + "protected by BY HOMIE" note), full mock flow (`discover --mock` → `pair` → `authorize` [default safe caps] → `revoke` refused re-auth → `forget` → fresh discover/pair/authorize with `TERMINAL_EXECUTE` → `health` HEALTHY → `files read README.txt` → `exec get-process` cleanly REJECTED non-TTY [safe guard, audited]), `audit list` showing discover/pair/authorize/revoke/exec/files with approval+result.
- **Docs**: `docs/{local-control,devices,network,device-security,remote-assist}.md` + `PHASE-8-REPORT.md` + `docs/external-ai-tools.md` (freebuff).

### Blocked
- **OpenAI credits `credit_balance_exhausted`** (inherited, live AI acceptance blocked) — does NOT block Phase 8; local functionality fully verified.
- Transports are process-scoped; real remote device execution needs a daemon/host-injected connector (no daemon ships in Phase 8).

## Next Move (ordered)
1. Phase 8 is complete. Any follow-ups: optional device daemon for real remote connectors; web `/api/network/devices|environments` backed by the registry (routes already exist); interactive CLI approval demo on a real TTY.
2. If live AI acceptance is the goal: top up OpenAI credits, then run the Phase 6 acceptance line.
3. When building on top, keep `PHASE-8-CONTINUATION.md` updated per the session-end instructions below.

## Relevant Files
- New Phase 8 runtime: `runtime/src/system/{types,powershell,system-info,processes,services,disks,memory-cpu,network-info,environment,windows,index}.ts`; `runtime/src/audit.ts`; `runtime/src/device/{device-types,device-registry,risk,connector,local-connector,remote-services,remote-assist,index}.ts`.
- Modified: `runtime/src/runtime.ts` (fields/create/registerDeviceConnector/terminalFor/detectPeerOnPort/status/doctor/deviceSummary), `runtime/src/index.ts` (exports).
- CLI: NEW `cli/src/commands/{system,services,network,audit}.ts`; REWRITTEN `cli/src/commands/{devices,processes}.ts`; UPDATED `cli/src/commands/{security,terminal}.ts`; UPDATED `cli/src/index.ts`.
- Labs: `labs/mock-device/{package.json,README.md,src/mock-device.ts,src/index.ts}`.
- Integration points: `cli/src/{args,ui,repl,bootstrap}.ts`, `packages/security/src/{approvals,permissions,commands,paths,redact,index}.ts`, `services/executor/src/{types,base,powershell,cmd,spawn,index}.ts`, `runtime/src/{state,logging,device-manager,security-service,doctor,config}.ts`, `vitest.config.ts`, root/runtime/cli tsconfigs, root `package.json`.

## Session-end instructions for the next assistant
- `cli/src/commands/devices.ts` imports the mock connector via relative path `../../../labs/mock-device/src/index` — keep this pattern.
- When writing runtime tests, mirror `runtime.test.ts` (construction with FakeExecutor inside `runtime/src/`).
- Keep everything DEMO/MOCK-labeled; never touch port 3000; never run shutdown/restart in tests or smoke.

## External AI installed (offsession request)
- `freebuff` installed globally (`npm install -g freebuff`, verified `freebuff --version` = 0.0.194). Ad-supported free coding-agent CLI built on Codebuff; processes code via their remote platform (country-based full/limited mode; may personalize ads; some models may train on submissions). Documented in `docs/external-ai-tools.md`. NOT part of the BY AI Phase 1-8 runtime or its risk/approval/audit pipeline.
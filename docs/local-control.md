# Local PC Control (Phase 8)

BY AI can inspect and — with explicit approval — manage the local Windows PC.
Everything is executor-backed (controlled shell), classified by `CommandPolicy`,
risk-rated by the central `RiskAssessment` table, and written to the redacted
activity audit log.

## Read-only (SAFE, no approval)

| Command | What it shows |
|---|---|
| `byai system info` | OS, host, user, CPU, memory, uptime/boot time |
| `byai system resources` | CPU load + memory + disk usage (live PowerShell) |
| `byai system power` | read-only power summary + list of control actions |
| `byai processes list` / `byai ps list` | BY AI-owned processes + top system processes |
| `byai process inspect <pid\|name>` | one process: path, memory, CPU time, listening ports |
| `byai services list` | Windows services: status + start type |
| `byai services inspect <name>` | one service in detail |
| `byai security scan` / `firewall` | security scan + firewall profiles (read-only) |

## Control actions (approval-gated)

Every mutating action shows an **ACTION PREVIEW** (kind, target, risk) first and
requires an explicit confirmation. Nothing runs without it.

| Command | Risk | Confirmation |
|---|---|---|
| `byai process stop <pid>` | HIGH | y/n approval; refuses BY AI's own pid; never stops itself |
| `byai services start\|stop\|restart <name>` | MEDIUM | y/n approval with preview |
| `byai system sleep` / `hibernate` | LOW | y/n approval |
| `byai system shutdown` / `restart` | CRITICAL | type the action word to confirm |

BY AI **never** runs shutdown/restart/sleep on its own; they exist only as
user-initiated, strongly-confirmed commands. The controlled terminal
(`byai terminal [--shell powershell|cmd]`) remains workspace-confined with
BLOCKED commands refused before execution.

## Audit

Every control action records an `ActivityAuditLog` entry (user, device,
environment, action, redacted arguments, approval, result, duration). View it
with `byai audit list`; clear with `byai audit clear` (confirmed). Arguments go
through `SecretRedactor`, so secrets never reach disk state.
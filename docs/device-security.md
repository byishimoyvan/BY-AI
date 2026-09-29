# Device & Control Security (Phase 8)

How Phase 8 keeps local PC control and remote devices safe. Read together with
`docs/devices.md`, `docs/local-control.md`, `docs/privacy.md`.

## Central risk policy

All Phase 8 actions route through one data-driven table
(`runtime/src/device/risk.ts`) so permission logic is never scattered:

| Risk | Meaning | Requirement |
|---|---|---|
| SAFE | read-only | runs directly |
| LOW | minor effect | policy-approved; light confirmation shown |
| MEDIUM | state change | explicit approval |
| HIGH | security/control action | explicit approval + strong warning |
| CRITICAL | machine/file destruction, surveillance | strong confirmation (typed) |
| BLOCKED | never allowed | refused + audited, even if requested |

Blocked by policy (non-exhaustive): network scanning, firewall disabling,
account creation, credential access, surveillance capture without a typed
grant, and any action with no policy entry (unknown ⇒ BLOCKED).

## No covert behavior (guarantees)

- No silent agent installation — `byai devices agent prepare` only prints
  instructions after explicit confirmation.
- No persistence tricks, hidden accounts, AV/firewall muting.
- No credential / screen / audio / camera capture without a typed `GRANT`.
- Port 3000 (BY HOMIE) is never touched.
- Process termination requires approval and refuses BY AI's own pid.

## Approval model

`ApprovalService` (DB when online, in-memory fallback offline) owns the
queue: create → approve/reject → execute. The terminal, remote commands and
file writes all share the same service, so `byai approvals list` shows every
pending decision in one place. Rejections are executed as *non-execution* and
still recorded.

## Audit trail

`ActivityAuditLog` (state key `audit.log`, capped at 500 entries) records WHO
(user), WHAT (action + redacted arguments), WHERE (device + environment), WHEN
(timestamp) and RESULT (SUCCESS/FAILED/REJECTED/BLOCKED + duration). Arguments
and errors pass through `SecretRedactor` before storage — secrets never reach
disk. View: `byai audit list`.

## Capability model

12 capabilities; the default authorization grants only the safe read set
(`SYSTEM_INFO`, `PROCESS_READ`, `SERVICE_READ`, `FILES_READ`, `NETWORK_INFO`).
Control capabilities (`TERMINAL_EXECUTE`, `PROCESS_CONTROL`, `SERVICE_CONTROL`,
`FILES_WRITE`) must be requested explicitly. Surveillance capabilities
(`SCREEN_CAPTURE`, `AUDIO`, `CAMERA`) additionally require a typed `GRANT`.

## Remote assist sessions

Human-in-the-loop sessions are lifecycle-enforced
(`REQUESTED → APPROVED → ACTIVE → ENDED`, 30-min TTL, auto-expire) and can only
start on an AUTHORIZED device. See `docs/remote-assist.md`.
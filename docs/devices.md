# Devices (Phase 8)

Authorized-device management: discovery, pairing, authorization, inventory,
health, approval-gated remote commands and files.

## Core rule: discovery is NOT authorization

```
DISCOVERED  --pair-->  PENDING_AUTHORIZATION  --authorize-->  AUTHORIZED
     |                       |                                   |
   (no actions)        (no actions)                    (capability-gated)
AUTHORIZED --revoke--> REVOKED     policy hit --> BLOCKED (terminal)
```

- **discover** registers a device (`DISCOVERED`, no capabilities).
- **pair** records your explicit intent (`PENDING_AUTHORIZATION`).
- **authorize** is the real act: only a paired device can be authorized; it
  grants the default safe capability set plus any explicitly requested ones.
- **revoke** immediately blocks every remote action (`DEVICE_NOT_AUTHORIZED`).
- **block** is terminal until removed (`forget`).

Capability gate: every remote call funnels through
`DeviceRegistry.assertExecutable(id, capability)` — one place, no duplicated
permission logic.

## Commands

```
byai devices list                          # inventory + environment + transport
byai devices discover --mock               # register the DEMO/MOCK lab device
byai devices discover --name X --host H     # register a discovered device
byai devices pair <id>                      # PENDING (confirmed)
byai devices authorize <id> [--capabilities A,B]   # AUTHORIZED (confirmed)
byai devices revoke <id> [--reason R]       # revoke (confirmed)
byai devices block <id> [--reason R]        # block (confirmed)
byai devices inspect <id>                   # full record + transport
byai devices health <id>                    # connector health (read-only)
byai devices exec <id> "<command>"          # approval-gated remote command
byai devices files <id> ls|read|write|delete ...  # read auto, write gated, delete CRITICAL
byai devices forget <id>                    # remove from registry (audit kept)
byai devices agent prepare                  # explicit agent instructions (no silent install)
```

## Remote command gate order

1. `assertExecutable(deviceId, 'TERMINAL_EXECUTE')` — authorization + capability
2. `classifyCommand` — BLOCKED commands refused + audited before anything runs
3. risk policy + explicit approval (MEDIUM and above) via `ApprovalService`
4. execution through the registered `DeviceConnector`
5. redacted audit entry (approvals/rejections both recorded)

SAFE commands on the local computer auto-run; anything on a remote/mock device
or any non-SAFE command requires approval.

## Mock lab device

`byai devices discover --mock` registers a clearly-labeled **DEMO/MOCK** device
(`labs/mock-device`). It simulates a transport with canned in-memory strings —
no network, no real machine, every output prefixed `[MOCK:...]`. Use it to
exercise the whole pair → authorize → approve → audit pipeline safely.

## Sensitive capabilities

`SCREEN_CAPTURE`, `AUDIO`, `CAMERA` are surveillance-class: they are never part
of a default authorization. Requesting them requires a typed `GRANT` after an
extra warning. No covert capture exists anywhere in the pipeline.
# Remote Assist (Phase 8)

Assisted, human-in-the-loop sessions on an AUTHORIZED device. A session is a
consent window with a TTL — it is not a persistent backdoor.

## Lifecycle

```
REQUESTED  --approve-->  APPROVED  --start-->  ACTIVE  --end-->  ENDED
    |                        |                    (ttl expires)
 REJECTED                 EXPIRED <---------------+
```

- Only an **AUTHORIZED** device can be requested (`DEVICE_NOT_AUTHORIZED`
  otherwise).
- `REQUESTED`/`APPROVED` sessions **auto-expire** after 30 minutes
  (`RemoteAssistManager` TTL) — no session silently stays open.
- Ending/rejecting is recorded in the redacted audit log.
- Revoking a device in flight ends its active sessions.

## Commands

```
byai devices assist list
byai devices assist request <device-id>    # REQUESTED (confirmed, MEDIUM risk)
byai devices assist approve <session-id>   # APPROVED (confirmed)
byai devices assist start <session-id>     # ACTIVE
byai devices assist end <session-id>       # ENDED
```

State lives under the `assist.sessions` state key; sessions carry the device
name, requesting user, granted capabilities and timestamps.

## Safety notes

- A session grants only the capabilities it was requested with (defaults:
  `SYSTEM_INFO`, `PROCESS_READ`, `SERVICE_READ`, `NETWORK_INFO`).
- Session actions still pass through the same capability gate, risk policy,
  approval and audit layers as any other remote action — the session does not
  bypass them.
- There is no hidden/persistent session concept anywhere in the code.
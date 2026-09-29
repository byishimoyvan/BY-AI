# Mock Device Lab — DEMO ONLY

This folder contains a **simulated device connector** for the BY AI Phase 8
"authorized devices" pipeline. It is **MOCK** everywhere: no real network
traffic, no real agent, no real machine.

## What it is for

So you can exercise the full path safely:

```
byai devices discover --mock      # register the mock device (state: DISCOVERED)
byai devices pair mock-pc         # explicit pairing (state: PENDING_AUTHORIZATION)
byai devices authorize mock-pc    # explicit authorization (state: AUTHORIZED)
byai devices health mock-pc       # read-only health check
byai devices exec mock-pc --command "get-process"   # approval-gated command
byai devices files mock-pc ls /   # approval-gated file listing
```

Every exec result is prefixed `[MOCK:...]` and `byai devices list` shows the
device kind as `mock`. No credential, screen, camera, or microphone capture is
possible — the connector only returns canned strings from memory.

## Files

- `src/mock-device.ts` — the `MockDeviceConnector` implementing
  `DeviceConnector` (the same seam used by the local executor transport).
- `src/index.ts` — exports.

# Network (Phase 8)

Read-only network management backed by live local queries. BY AI never scans
networks, probes random hosts, or modifies interfaces.

## Read-only (SAFE)

| Command | What it shows |
|---|---|
| `byai network info` | interfaces + trust environments overview |
| `byai network interfaces` | adapters: type, status, IPv4/IPv6, MAC, speed |
| `byai network ports` | listening ports (sorted) + BY HOMIE note for port 3000 |
| `byai network port <n>` | single-port inspection (pid, process, BY HOMIE flag) |
| `byai network connections` | live TCP connections (local/remote/owner) |
| `byai network ping <host>` | single-host diagnostic ping (never a scan) |

`NETWORK.scan` is **BLOCKED** in the risk policy: only a single, user-provided
host may be pinged, and hosts are validated against a strict pattern.

## BY HOMIE (port 3000) protection

Port 3000 belongs to BY HOMIE/another project. BY AI:

- **never** stops, modifies, binds, or claims port 3000;
- probes it only to report (`runtime.detectPeerOnPort(3000)`), action
  `NOT_TOUCHED`;
- `byai network ports` marks a detected port 3000 with `byHomie = YES`;
- doctor/status report the peer as observed, not owned.

## Trust environments

Devices are associated with named trust environments (stored in the device
registry under state key `networks`).

```
byai network environments                # list (default env always exists)
byai network env-create "<name>" [--description "..."]
```

Creating an environment is `MEDIUM` risk (recorded + approval-flagged in the
audit log). The default environment ("Local environment") is created on first
boot and is where local + authorized devices live unless grouped otherwise.
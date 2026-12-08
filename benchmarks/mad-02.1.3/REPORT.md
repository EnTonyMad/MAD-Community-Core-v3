# MAD-02.1.3 · dispatcher checkpoint

Checkpoint recorded at `2026-12-08T13:53:07Z`; monotonic clock `1316139447664 ns`. This continues Draft PR #30 on the existing branch. No measurement series had started at this checkpoint.

## Provenance and gate

* Baseline: `ca8959c112b356a60b83f644268b470789654e09`.
* Previous reviewed PR HEAD: `6e07646ae84b930f41e55d5f0b6ec3ae423d503a`.
* Provider preflight: user reports public Cloud preflight complete. Account-level provider gate is explicitly not passed; external provider runs and provisioning remain prohibited.
* Provider requests: 0. No provider DSN or account was accessed.
* No protocol, WBS, CI, product, Dev/Production, MAD 2.2 or MAD-02.1.4 changes.

## Why no series is active

Dot's review identified missing runner, adapter result comparison, and incorrect local recovery/runtime claims. The corrections are now implemented, and the latest functional run completed. I have not started P/S yet: before doing so I am saving this reviewed code checkpoint and safe evidence in PR #30, then I will perform the runner's live resource/runtime gate. This prevents starting a 15 min 30 sec uninterrupted window on uncommitted code or without its resource guard.

The next bounded action is to execute the complete P/S series on each local runtime in the plan's order, only if the runner's resource gate passes. Each is 10 minutes real warm-up, 10-read cold probe, 10-read warm probe, 5 minutes at the protocol's 10× phase, and 30 seconds at its 30× phase. The runner has no accelerated clock. It currently implements P/S only; it does not claim N/D1/D2/D3/D4 series support yet. No long-window series is to be joined after interruption.

## Runtime inventory

| Runtime | Actual engine | Status | Interpretation boundary |
|---|---|---|---|
| D1 candidate | Python SQLite | available; smoke passed | D1 local emulation only, no Worker or D1 characteristics |
| Turso candidate | embedded libSQL via `@libsql/client` `file:` | available; smoke passed | local libSQL only, not Turso Cloud |
| Neon candidate | PostgreSQL 17 Docker image | available; smoke passed | local PostgreSQL only, not Neon |

PostgreSQL container `mad213-postgres-gate` was restarted with loopback-only port 55432, 1 CPU, 1 GiB RAM/swap, and 128 PID limit; `pg_isready` passed. Its password is synthetic and transient in the Cloud container; no DSN is stored in repository files. Python driver `psycopg[binary]==3.2.9` is installed under `/tmp/mad213-python-deps`. Embedded libSQL client `@libsql/client@0.15.15` is installed under `/tmp/mad213-libsql`. These are local runtime dependencies, not project dependencies.

Cloud resource observation: 3 CPU affinity, cgroup RAM 8 GiB, and 5,520,846,848 bytes free at the initial gate observation. The runner requires ≤4 CPUs, ≤8 GiB memory, ≥256 MiB free reserve, checks a 10 GiB scratch ceiling, and limits its process address space to 8 GiB. The PostgreSQL container has separate enforced limits. A P run has not yet produced a live gate result.

## Functional evidence

Latest functional invocation completed with exit 0; reported elapsed time `2,697,483,976 ns` (functional checks only). S/M/L deterministic generator/oracle checks passed. On each of the three local adapters, S input loaded as 3,966 canonical rows including one explicit smoke write. A duplicate delivery remained one row. A real isolated copy was made and restored; a deliberate extra corruption row changed the state hash; recovery from the confirmed copy restored it; 20 synthetic replay events then matched the independent oracle. Provenance, unknowns, conflict quarantine and fixed permission/revocation vector were preserved across restore.

Common full recovery state SHA-256: `5e97ed6c1509c5a6e0d981dcf1073fa2f8d795d01c0dc7c6b582190145474145`. Common conflict/authority metadata SHA-256: `1243cc1bd5ab2fc78dfddf441e0609a6f8179966d104cae599dca379b007407b`. Generator fixture aggregate hashes: S `fc776b25bdf46f322964470335220889a3cb9594029a1685e90843d34b3bfb8c`; M `59fccbc3192a5f909febd2d13f22d20058b445731aa5b3f09b8faa684525662c`; L `7692454110e73f93985181b88bbef17c1e7b0c7da2fdc6e5e7930eb9452059d0`.

## Series matrix at checkpoint

| Candidate / contour | P/S full series | Other measurement series | Status |
|---|---:|---:|---|
| D1 local SQLite emulation | 0 | 0 | no performance result |
| Embedded libSQL local | 0 | 0 | no Turso result |
| PostgreSQL 17 local | 0 | 0 | no Neon result |
| Cloud providers | 0 | 0 | gated / prohibited |

No raw performance logs exist yet. Planned raw log/checkpoints will be written to private `/tmp/mad213-private` on the Cloud environment; no closed long-lived artifact store is configured in this session. Safe synthetic evidence is stored in this PR scope. The Cloud temp location's survival after environment replacement is not guaranteed; if a replacement happens, the run must be considered interrupted/INCONCLUSIVE unless the raw evidence was verified elsewhere.

The result is not PASS. It is a harness/runtime functional checkpoint only; cold Worker/cloud behavior, provider quotas, billing, cloud latency/CPU/bytes, and protocol acceptance remain INCONCLUSIVE. No stack is selected; FG-01–FG-07 remain open.

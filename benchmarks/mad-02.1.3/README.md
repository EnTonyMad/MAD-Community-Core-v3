# MAD-02.1.3 synthetic benchmark harness

Isolated synthetic work on baseline `ca8959c112b356a60b83f644268b470789654e09`, continuing Draft PR #30. No provider accounts, DSNs, cloud resources, live sources, or external API calls are used. The accepted benchmark protocol is unchanged.

## Runtime identities

* `D1_LOCAL_EMULATION`: Python SQLite. This does not model D1 bindings, Workers, Cloudflare quotas, or network behavior.
* `LIBSQL_LOCAL_EMBEDDED_NOT_TURSO`: local embedded libSQL through `@libsql/client` file runtime. It is not Turso Cloud.
* `LOCAL_POSTGRES_17_NOT_NEON`: isolated PostgreSQL 17 in Docker, loopback-only, 1 CPU/1 GiB/pids 128. It is not Neon.

Provider measurement remains blocked by the account-level gate despite public Cloud preflight. No provider setup or request is permitted in this work.

## Checks and recovery

Functional smoke checks exercise deterministic S/M/L fixture generation and independent oracle rules. For each available local runtime they load full S state, test a duplicate delivery, conflict quarantine, provenance, aggregate/read/write, the authority/revoke vector, create a real isolated data copy, restore it, detect a deliberate corruption, restore from the confirmed copy, replay 20 synthetic events, and compare full state and metadata hashes to the independent oracle. Smoke checks are not protocol series.

Install the isolated local-only drivers as described in the current workspace setup; the install targets are under `/tmp` and are not repository dependencies. PostgreSQL uses only `MAD_LOCAL_POSTGRES_DSN`, which must point to loopback. The code does not read or use provider DSN variables.

```sh
python3 benchmarks/mad-02.1.3/harness.py functional --out /tmp/mad213-functional
python3 benchmarks/mad-02.1.3/harness.py generate --scale S --out /tmp/mad213-fixtures
```

The limited measurement entry point currently supports only the complete P/S protocol series and refuses reused series IDs:

```sh
MAD_LOCAL_POSTGRES_DSN='postgresql://postgres:<local-only-password>@127.0.0.1:55432/benchmark' \
python3 benchmarks/mad-02.1.3/harness.py run-p --scale S --adapter postgres-local \
  --series-id P-S-local-pg-r1-<unique-id> --out /tmp/mad213-private
```

The runner applies a local resource gate, records actual UTC and monotonic times, fixture/runtime IDs, per-command raw latency/input/counters, and periodic atomic checkpoints. Warm-up and P phases use real monotonic windows; no fake clock or window joining is used. Raw logs/checkpoints stay in the Cloud runner's private `/tmp/mad213-private`, not GitHub. Safe synthetic summaries/checkpoints may be committed under this scope. A new whole series must use a new ID; an interrupted window is INCONCLUSIVE.

Current checkpoint: adapters/recovery functional checks pass; runner compiles; P/S series has not started; provider requests are zero. See `REPORT.md` and `evidence/dispatcher-checkpoint.json`.

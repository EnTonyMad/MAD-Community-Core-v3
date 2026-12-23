# MAD-02.1.3 synthetic benchmark harness

Isolated synthetic work on baseline `ca8959c112b356a60b83f644268b470789654e09`, continuing Draft PR #30. No provider credentials, cloud resources, live sources, or provider runtime API calls are used in this work. The accepted benchmark protocol is unchanged.

## Runtime identities

* `D1_LOCAL_EMULATION`: Python SQLite. This does not model D1 bindings, Workers, Cloudflare quotas, or network behavior.
* `LIBSQL_LOCAL_EMBEDDED_NOT_TURSO`: local embedded libSQL through `@libsql/client` file runtime. It is not Turso Cloud.
* `LOCAL_POSTGRES_17_NOT_NEON`: isolated PostgreSQL 17 in Docker, loopback-only, 1 CPU/1 GiB/pids 128. It is not Neon.

Provider measurement remains blocked by the account-level gate despite public Cloud preflight. The Workers cloud adapter source is present but no provider setup, deployment, request, or cloud measurement is permitted in this work.

## Read-only telemetry and continuity gates

`telemetry_gate.py` validates a provider snapshot against exact account/resource IDs, complete UTC window, observation time, counter set, and remaining reserve. It makes no network calls. No snapshot from caller-supplied JSON or app counters can open a live gate. Current source limits are recorded in `CONTRACTS`: Cloudflare Analytics GraphQL is explicitly not the billing source, and Workers analytics can lag in the latest minutes; D1 result metadata is per-query only and does not provide account-wide daily Workers CPU/request headroom; Turso's Platform API returns per-database interval totals (`rows_read`, `rows_written`, `storage_bytes`, `bytes_synced`) but documents no bounded update latency/observation timestamp; Neon consumption metrics return `compute_unit_seconds` and public network bytes for supported usage-based plans, update about every 15 minutes, and are unavailable on Free. These are suitable for later reconciliation, not stop-before-next-operation in this short benchmark. See official sources: [Cloudflare Analytics GraphQL](https://developers.cloudflare.com/analytics/graphql-api/), [Workers metrics and analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/), [D1 Worker API](https://developers.cloudflare.com/d1/worker-api/), [Turso database usage API](https://docs.turso.tech/api-reference/databases/usage), [Neon consumption metrics](https://neon.com/docs/guides/consumption-metrics), [Neon billing usage](https://neon.com/docs/introduction/monitor-usage).

`continuity.py` provides atomic local writes with fsync and read-back byte/SHA receipt, and marks an abandoned PREPARED/IN_PROGRESS checkpoint INCONCLUSIVE without resuming it. P/S and D2 runners now require an authoritative runner lease before the live resource gate; this Cloud session has no trusted lease issuer/verifier, expiry bound, session-independent runner, or durable raw-evidence sink, so both refuse before measurement. Checkpoint heartbeats already record UTC/monotonic update time and current raw hash; summary receipt sidecars confirm only the local filesystem copy. They do not prove survival after the Cloud session ends. A subsequent attempt must use a fresh complete series ID and cannot stitch the old window.

Reproducible local checks:

```sh
python3 -m unittest discover -s benchmarks/mad-02.1.3 -p 'test_telemetry_continuity.py' -v
python3 -m py_compile benchmarks/mad-02.1.3/{continuity,telemetry_gate,harness,d2_runner}.py
```

The tests verify identity/window/freshness/reserve rejection, delayed-feed rejection, atomic byte/SHA read-back, interrupted checkpoint recovery, untrusted lease rejection, and that both runners stop before the live resource gate. They are not benchmark measurements. The real-window continuity check remains blocked until an independently supervised free runner and persistent owner-only destination are proven; local simulation cannot substitute for that evidence.

## Checks and recovery

### Offline cloud preflight diagnostic

The P/S code path now contains a Cloudflare Worker endpoint and a Python adapter for Workers+D1, Workers+Turso, and Workers+Neon. It is not deployed or configured. The existing offline diagnostic inventories missing inputs against the unchanged plan caps and session lower bounds, but it **always returns `BLOCKED`** and the P/S runner refuses before creating output or contacting an endpoint. JSON values are claims; hashes, owner declarations, resource IDs, and booleans are not verified evidence. The diagnostic makes no provider calls and does not establish Free-tier quota, account isolation, or session lifetime.

```sh
python3 benchmarks/mad-02.1.3/cloud_preflight.py
python3 -m unittest discover -s benchmarks/mad-02.1.3 -p 'test_cloud_preflight.py'
(cd benchmarks/mad-02.1.3/workers && npm ci && npm run check && npm test)
```

The input option accepts a local JSON claim file for diagnostic only: `python3 benchmarks/mad-02.1.3/cloud_preflight.py --input claims.json`. Output is deliberately redacted to known schema fields and process exit 2 means the diagnostic is blocked, not a test failure. Fixed windows are lower bounds (600 seconds warm-up plus the accepted scenario window); the plan does not bound setup, probes, or cleanup duration. No caps or protocol fields are changed here.

The Worker adapter uses D1 bindings, `@libsql/client/web` 0.18.0, and `@neondatabase/serverless` 1.2.2. Wrangler 4.172.1 is pinned for local bundle checks. Each provider has a Worker config template with measurements disabled; the D1 template has invalid resource ID placeholders. `schema.sql` is for newly created benchmark databases only and is not applied by code. SDK credentials are read only from runtime bindings/secrets: D1 bindings `BENCHMARK_DB` and `BENCHMARK_RESTORE_DB`; Turso secrets `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `TURSO_RESTORE_DATABASE_URL`, `TURSO_RESTORE_AUTH_TOKEN`; Neon secrets `NEON_DATABASE_URL` and `NEON_RESTORE_DATABASE_URL`. The Worker gate/token/allowlist are runtime values, not committed credentials. No Worker or database was deployed or contacted. Official APIs: [Cloudflare D1 Worker API](https://developers.cloudflare.com/d1/worker-api/), [Turso TypeScript SDK](https://docs.turso.tech/sdk/ts/quickstart), and [Neon serverless driver](https://neon.com/docs/serverless/serverless-driver).

The accepted P/S runner adapter names are `workers-d1`, `workers-turso`, and `workers-neon`. For example, `python3 benchmarks/mad-02.1.3/harness.py run-p --scale S --adapter workers-d1 --series-id P-S-workers-d1-r1-<unique-id> --repetition 1 --out /tmp/mad213-cloud-private` currently stops at the existing verified account/resource gate before creating output or making a network request. Do not deploy the templates or run this command until the report's clearance conditions, runtime resource telemetry, session lifetime, isolated primary/restore databases, runner continuity, and private evidence storage are verified. Confirmation or access alone does not clear it.

The adapters enforce a 12,000 Worker-request per-series ceiling client-side and send at most 30 SQL statements per Worker request. D1 returns rows-read/written from D1 result metadata when present; Turso and Neon SDK responses do not provide the exact provider billing counters needed for all plan budgets. Provider network bytes, Turso billed rows read, Neon CU-hours, Worker p95 CPU and account-wide daily quota are not inferred from logical operations. Those unsupported measurements remain INCONCLUSIVE and keep the gate closed.

Worker series claim a unique series/manifest/repetition in the benchmark schema before loading; claimed IDs cannot be reused. Raw CSVs open exclusively, checkpoints record the running hash and observed Worker-request/DB-row counters, and a closed CSV is made read-only. This is local file protection and hashing, not durable storage; private Library read-back is still required before any future cloud measurement.

Functional smoke checks exercise deterministic S/M/L fixture generation and independent oracle rules. For each available local runtime they load full S state, test a duplicate delivery, conflict quarantine, provenance, aggregate/read/write, the authority/revoke vector, create a real isolated data copy, restore it, detect a deliberate corruption, restore from the confirmed copy, replay 20 synthetic events, and compare full state and metadata hashes to the independent oracle. Smoke checks are not protocol series and are not repeated unless code changes require it.

Install the isolated local-only drivers as described in the current workspace setup; the install targets are under `/tmp` and are not repository dependencies. PostgreSQL uses only `MAD_LOCAL_POSTGRES_DSN`, which must point to loopback. The code does not read or use provider DSN variables.

```sh
python3 benchmarks/mad-02.1.3/harness.py functional --out /tmp/mad213-functional
python3 benchmarks/mad-02.1.3/harness.py generate --scale S --out /tmp/mad213-fixtures
```

The first limited measurement entry point supports the complete P/S protocol series on D1-local emulation and refuses reused series IDs. The trace manifest is committed and verified by the runner before it opens a series. Run the live resource gate after the code/manifest commit:

```sh
python3 benchmarks/mad-02.1.3/harness.py resource-gate --out /tmp/mad213-private
python3 benchmarks/mad-02.1.3/harness.py run-p --scale S --adapter d1-local-emulation \
  --series-id P-S-d1local-r1-<unique-id> --repetition 1 --out /tmp/mad213-private
```

D2/S local SQLite emulation is available through `d2_runner.py`. The D2/S manifest fixes 100 unique synthetic deliveries, 10 duplicates, one conflicting delivery, and 10 scheduled retries for five selected events at 5 and 30 seconds after their actual first attempt; it also fixes 100 reads, 20 permission checks, and a 20-minute real window with the only simulated DB error window at minutes 5–6. Before the full run, `preflight` checks manifest totals, duplicate/conflict semantics, full state and metadata against independent fixture rules, the authorization/revocation vector, and an actual isolated SQLite-copy restore. Run the live resource gate inside `run`; the runner also captures periodic resource observations. Each series includes the plan-required 10 cold probes, 600-second/120-operation warm-up, 10 warm probes, then the independent 1,200-second D2 window. It uses real monotonic time and a fresh series ID; no fake timers or provider requests are used.

```sh
python3 benchmarks/mad-02.1.3/d2_runner.py preflight --out /tmp/mad213-private
python3 benchmarks/mad-02.1.3/d2_runner.py run --series-id D2-S-D1local-r2-<unique-id> --repetition 2 --out /tmp/mad213-private
```

Use the same command form for repetition 3 with an ID beginning `D2-S-D1local-r3-`. The runner requires the repetition number explicitly and checks that it agrees with the unique series ID, generated and committed repetition manifest, checkpoint, CSV rows, and final summary. The r1 manifest remains unchanged; r1/r2/r3 manifests have identical workload parameters and command digests, differing only in the repetition index. Run repeats sequentially, with a fresh live resource gate for each; never join or resume a partial 1,200-second window.

The P/S trace is fixed by seed `21011`, independent of series ID and runtime. It has 4,030 unique R commands, including 1,229 nested A classifications, 184 W, 256 U, and six scheduled synthetic poll attempts (F08×2, F18×2, F12×2). Each probe batch is 2 list, 2 card, 2 profile, 2 aggregate, 2 permission reads. Exactly 202 deterministically selected 5% p95 read packets carry 2× serialized payload. The runner records actual UTC and monotonic times, per-command input, payload marker/size, outcome, and measured adapter statement deltas; uninstrumented counters remain null. It checks completion inside the allotted window, exact class counts, errors, resource headroom, oracle state and rights. Cloud cold-path results remain INCONCLUSIVE.

Future Workers P/S runs validate `evidence/p-s-cloud-preflight-manifest-v1-r{1,2,3}.json` against the live deterministic `build_p_trace()` output with strict full-object equality. The versioned files carry repetition identity, generated `read_profile`, trace digest, and the SHA-256 of the unchanged historical source manifest. Local runs continue using their historical manifest path. This does not alter trace contents or authorize a run; cloud preflight and the continuity lease still block before the manifest is read or any provider request is possible.

The optional PostgreSQL adapter is `LOCAL_POSTGRES_17_NOT_NEON`. Before it loads psycopg or connects, it parses and allowlists only `postgresql://postgres:<password>@127.0.0.1:55433/benchmark`, rejects query/network overrides and hostaddr/multiple hosts, and verifies the exact CID recorded for the labelled test container, PostgreSQL image ID, running status, exact loopback-only published port and CPU/RAM/PID limits. It then connects with explicit loopback parameters and clears ambient `PG*` routing overrides for connection setup. Existing, remote, or otherwise unproven DB targets are rejected before connect.

Warm-up and P phases use real monotonic windows: 600 seconds warm-up, then 300 and 30 seconds. There are no fake clocks or joined windows. Raw CSV/checkpoints stay in the Cloud runner's private `/tmp/mad213-private`, not GitHub. No durable closed artifact store is attached to this session, so `/tmp` survival after environment replacement is not guaranteed. Commit only safe synthetic manifests and summary hashes. A new whole series must use a new ID; an interrupted window is INCONCLUSIVE.

The baseline plan requires three complete repetitions per candidate: r1/r2 are uniform and r3 is 80% of reads on 20% of objects. The historical r3 raw file is preserved as a factual uniform control and is not a protocol repetition. Valid uniform P/S repetitions are r1 and corrected r2c (2/2 for the uniform profile); the skew r3 protocol repeat completed as `P-S-D1local-r3-skew-20261208T2030Z` (1/1). Two earlier r2 attempts remain separately marked INCONCLUSIVE; the due-deadline wake-up fix was included in r2c and the pending r3 harness. The aggregate candidate verdict remains INCONCLUSIVE because provider/cold-path telemetry is unavailable locally. The code stores the exact argv in each synthetic summary. See `REPORT.md` and the per-series evidence files under `evidence/`.

## Accelerated Delivery Order · local implementation

`screening.py` separates `MAD-02.1.3-B-INFRA-SCREEN-v1` local mechanics from the potential cloud profile plan `MAD-02.1.3-B-INFRA-CLOUD-SCREEN-v1`. Phase A now covers only safe execution admission: $0/no paid fallback, current account quota/reserve, exact isolation, enforced resource bounds, actionable telemetry, trusted runner continuity, and independent raw-result read-back. Workload compatibility, transaction behavior, performance, candidate recovery, portability, and autonomous operation are measured outcomes; they are not required to pass before their scenarios can start. A verified explicit gate FAIL is distinct from missing/invalid evidence (INCONCLUSIVE). Candidate review still rejects supplied counts and requires exactly the six unique named L profiles in fixed order, plan/runtime identity, read-back-verified summary/raw size+SHA, required metrics, zero unexpected errors, and oracle/authority equality. Local runtime profiles can never qualify for cloud selection.

Current cloud capability routing remains fail-closed. `cloud-status` lists all 18 fixed provider/profile slots without launching. D1 profiles are FAIL on the fixed budget arithmetic: the L seed is 139,300 logical records, already above the 15,000 D1 per-series rows-written cap before scenario operations. Turso/Neon profiles remain INCONCLUSIVE where no scenario runner/budget verifier exists; adapter statement counts are not treated as billed writes. The existing P/S dispatcher still rechecks preflight and continuity and currently blocks before any provider call. D4 requires a separately owner-supplied empty restore resource; the harness does not create one.

The continuity guard no longer receives `None` as a placeholder. It calls `require_authoritative_runtime_window()` and fails closed because the selected Codex Cloud environment exposes no session deadline, independent-runner guarantee, or attestation issuer/binding. No caller-supplied timestamp, JSON claim, or environment path can clear this gate. There is also no runner-accessible private result sink with an independent byte read-back API, so result preservation remains an admission blocker even though the earlier synthetic ZIP was uploaded to Library.

The live local run command below supports hash-checked, series-level continuation. Complete series are reused only after private raw size/SHA read-back. Incomplete windows remain INCONCLUSIVE and can only be retried under a new attempt ID. Raw CSV output must be directed outside the repository; the committed evidence summary contains safe synthetic results and raw hashes, never raw rows. The `/tmp` destination is ephemeral and does not prove durable Library retention.

```sh
python3 benchmarks/mad-02.1.3/screening.py plan
python3 benchmarks/mad-02.1.3/screening.py provider-plan
python3 benchmarks/mad-02.1.3/screening.py cloud-status
python3 benchmarks/mad-02.1.3/screening.py gates
python3 benchmarks/mad-02.1.3/screening.py run-local \
  --run-id screen-v1-<unique-id> \
  --out /tmp/mad213-screening-v1-<unique-id> \
  --summary-out benchmarks/mad-02.1.3/evidence/screening-v1-local-summary.json
python3 -m unittest discover -s benchmarks/mad-02.1.3 -p 'test_screening.py' -v
```

For candidate evidence, the bounded `evaluate-candidates` JSON input supplies named profiles and relative receipt paths only; size and SHA are re-read from `--evidence-root`. `route-profile` reports support without launching. `dispatch-p-s` accepts only the existing P/S protocol, checks the versioned historical manifest hash, then delegates to `harness.py run-p`, whose provider preflight, lease, resource, and safety checks remain authoritative. Do not place credentials in JSON.

The accelerated 24-hour profile is a 60-second synthetic replay; it is not a long-duration operational window. Full 24-hour N, 30-day autonomy, RPO/RTO acceptance, recovery witness, and FG-01–FG-07 remain required by the original protocol. No local profile earns provider, cloud-quota, network, physical-row, or cold-path evidence.

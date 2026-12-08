# MAD-02.1.3 · P/S pre-run checkpoint

Checkpoint time: `2026-12-08T14:20:34Z`; monotonic clock `2963032835240 ns`. This continues branch `benchmark/mad-02.1.3-harness` and Draft PR #30 from checkpoint `3222ba1a7d771c3a7fdd9644835d46a0db363584`.

## Scope and gate

* Baseline remains `ca8959c112b356a60b83f644268b470789654e09`.
* Provider preflight is reported complete, but the account-level provider gate remains failed. No external provider requests, account setup, or cloud provisioning occurred.
* No protocol, WBS, CI, product, Dev/Production, MAD 2.2, main, or MAD-02.1.4 changes.
* No measurement series was active at this checkpoint. The first P/S series starts only after this code/manifest commit and a live resource gate.

## Corrections applied after Dot's review

1. The 1,229 A classifications now execute inside 1,229 of 4,030 R commands. The P trace has 4,030 unique R commands, 184 W, 256 U: 4,470 unique interactive commands total. A is counted separately as a classification; it is not emitted as an extra top-level command.
2. Six real in-process mock poll events are scheduled in the 5 minute phase: F08×2, F18×2, F12×2. Each is logged as a background attempt; provider requests remain zero.
3. One fixed trace uses seed `21011`, baseline, scale and repetition, independent of series ID and adapter. The trace command digest is `a9038bcfb42a8c3fb479bb758ba3403289fd29c81cb81ab0f4665982148368ec`. Repeated execution with the same seed/repetition will use the same keys and order.
4. Cold/warm probes now have the exact 2 list + 2 card + 2 profile + 2 aggregate + 2 permission composition. The 10 minute warm-up has 90 unique commands classified as 90 R + 30 nested A.
5. Exactly 202 deterministically marked 5% read packets carry 2× serialized synthetic payload. Raw rows include the marker and payload byte count.
6. Per-operation local adapter statement deltas are instrumented. Unsupported telemetry is null; the runner does not estimate provider physical statements, rows scanned, network bytes, or cold provider state. Completion requires exact class counts, no errors, no resource stop, completion within the window, and oracle state/rights equality.
7. PostgreSQL connect is guarded before driver load/connect by strict URI parsing, loopback+port+database allowlist, rejection of query/network overrides and hostaddr/multiple hosts, and proof of exact test container ID, label, image ID, running state, exact loopback-only actual/configured mapping, and resource limits. Ambient `PG*` overrides are removed while opening the approved local connection. This path is not used for the requested D1-local P/S run.

## Runtime and resource state

The first P/S candidate is `D1_LOCAL_EMULATION` backed by Python SQLite; it is explicitly not D1 or Workers. Local embedded libSQL and local PostgreSQL remain separately labelled functional runtimes; neither represents Turso Cloud or Neon. No prior functional smoke was repeated in this continuation.

The runner applies CPU affinity, an 8 GiB process address-space ceiling, a 10 GiB scratch ceiling, and a 256 MiB free-space reserve. The gate will capture live CPU affinity, cgroup memory, and free scratch space immediately before the series. Its result is intentionally not pre-asserted here.

## Fixed trace evidence

The safe committed manifest is `evidence/p-s-trace-manifest.json`; file SHA-256: `8e0f4a6c39c29997753e86823d391a0a33bfcbd3d36004d1ed5d24e932ad8b08`. It pins S, P, repetition 1, seed, classification counts, 4,470 unique interactive commands, phase split, all six synthetic poll attempts, p95 selection rule and 2× multiplier. The runner verifies the committed manifest before opening a series.

## Measurement status and next action

Full P/S duration is real 600 s warm-up plus 300 s 10× and 30 s 30× load, with both 10-probe batches. No accelerated clocks are used. The runner refuses a reused series ID; any interruption is INCONCLUSIVE and a later run starts a new complete ID.

After committing this code/manifest to the same PR, run `resource-gate`, then immediately launch the first whole `P/S` series on D1-local if the live gate passes. Raw CSV/checkpoints remain only in Cloud `/tmp/mad213-private`; they are not added to public GitHub. There is no attached durable closed artifact store, so evidence survival across environment replacement is not guaranteed. Only safe synthetic summary, timestamps and hashes are to be committed afterward. One completed series cannot produce final candidate PASS; required repeats remain outstanding.

# MAD-02.1.3 · protocol correction checkpoint (2026-12-08)

## Repetition-profile audit and current status

The accepted plan requires uniform input traces for P repetitions 1 and 2, and a separate repetition-3 trace where 80% of reads target 20% of objects. The previous file `evidence/p-s-d1local-r3-summary.json` and its raw CSV remain unchanged as factual records of a completed uniform control run. That run is **NON-PROTOCOL CONTROL**; its metadata label `repetition=3` does not establish the required skew. Its raw SHA-256 remains `b0eaef9487de382ccd5633d6f8092af5b164c82e1a3050ac77d6f3eff8888b46`. The old claim that the three windows were 3/3 is superseded.

The valid local uniform P/S runs are r1 and corrected r2c: 2/2 for the uniform input profile. The new protocol skew repetition is recorded below; no uniform run was replayed.

The deterministic r3 manifest is `evidence/p-s-trace-manifest-r3-skew.json`, SHA-256 `f4d818f2fcb5e5a481f9d96091df6b5ea235af12d97d7f9e18bae9f1b5d3296d`. It fixes 4,030 read commands, 3,224 reads (80%) over 60 objects (20% of 300), and 806 reads over the remaining 240 objects; construction checks the distribution before returning the trace. The 202 doubled payload p95 packets are selected by the same seed-rank rule and recorded separately; uniform and skew percentile groups must not be pooled. Non-read classifications, six polls, nested A classification, probes, and protocol timing remain fixed.

## Required skew P/S repetition completed

Series `P-S-D1local-r3-skew-20261208T2030Z` ran on the committed runner at HEAD `a3c988ad55db2f51e098df05f903dbab42208dce`, scheduler `deadline-aware-next-due-v1`, Python 3.12.14, SQLite 3.53.1 / sqlite3 module 2.6.0, Linux 6.18.64 x86_64/glibc 2.41. Runtime label: `D1_LOCAL_EMULATION` (Python SQLite). The live pre-run gate passed with 3 effective CPUs, 8 GiB cgroup memory limit, 5,445,152,768 bytes free and 256 MiB minimum reserve; process CPU affinity and 8 GiB address-space ceiling applied. All 13 per-minute live resource snapshots passed (peak RSS 31,682,560 bytes; latest cgroup current memory 270,368,768 bytes).

Real windows: warm-up 600.001098 s (`20:31:58.857278Z`–`20:41:58.858392Z`); P-10x 300.000565 s (`20:41:58.863631Z`–`20:46:58.864199Z`), 3,437/3,437 unique commands and all six synthetic polls; P-30x 30.003222 s (`20:46:58.864253Z`–`20:47:28.867478Z`), 1,033/1,033 commands. Errors 0, resource stops 0, all operations completed within their windows. Counts: 4,030 R, 1,229 nested A, 184 W, 256 U; polls F08×2/F18×2/F12×2. Cold and warm probes each had 2+2+2+2+2. Skew distribution verified in actual command trace: 3,224/4,030 reads (80%) on 60/300 objects (20%); 806 reads on remaining 240; hot per-object 53–54, cold 3–4. The 202 p95 packets remain separately selected and carry 2× payload.

Expected, actual, independently copied/restored canonical state SHA-256: `3e2eaff1ec680eb77b8b9b44162eaa876bae0abb68811774180793c3cef3d308`; metadata/authority match true. Manifest SHA `f4d818f2fcb5e5a481f9d96091df6b5ea235af12d97d7f9e18bae9f1b5d3296d`; trace SHA `dae851e44c8b76a182087e744624b55842ab6f1720e6b419186e8efcbafd3d4e`; raw CSV 2,200,029 bytes, SHA `1bf47723f66cd66afd4d10af44eea743f4d9d67630473387dd7991d8e5b89547`. Private raw upload receipt confirmed matching size/SHA in the existing `MAD Community Core` Space Library (owner-only page); the Cloud `/tmp` copy remains ephemeral. Safe summary: `evidence/p-s-d1local-r3-skew-summary.json`.

Valid P/S local profile counts are now uniform r1/r2c 2/2 and skew r3 1/1; historical uniform r3 remains excluded as a non-protocol control. There are 3 actual complete P/S local windows across the two required profiles, but this is not a full benchmark PASS: repeat matrices for other scenarios/scales and cloud telemetry remain incomplete.

## D2/S attempt 1 stopped before valid retry schedule

The D2/S local preflight initially verified fixture/oracle, duplicate/conflict, authority/revocation and isolated copy restore. A live resource gate also passed (3 effective CPUs, 8 GiB memory limit, 5,436,739,584 bytes free). The first attempt `D2-S-D1local-r1-20261208T2052Z` completed the 10 cold probes, the real 600 s/120-operation warm-up, and 10 warm probes, and entered the D2 window at `2026-12-08T21:03:12.615450Z`. After its first startup deliveries, code review found retries were erroneously scheduled for every unique event rather than only the five selected events. It was stopped at `21:03:34.888017Z`, before any selected retry; the partial D2 window is discarded and not counted or stitched. Checkpoint is INCONCLUSIVE after 14 D2 deliveries. Raw CSV is 67,988 bytes, SHA-256 `d996de05a5243942f158004ec0d510e5ef8cceb7c9f3583a566cf38ebf640ef2`, uploaded to the existing owner-only Space Library with matching receipt. Safe checkpoint: `evidence/d2-s-r1-attempt1-inconclusive.json`.

The runner fix defines retries only for indexes 95–99, with exactly offsets +5/+30 seconds from each first actual attempt; preflight validates this pure schedule independently (no fake timers) plus the state/oracle/restore/rights gates. A new complete D2 series must use a fresh ID and live gate; no elapsed time or raw data from this attempt is reused.

A second attempt `D2-S-D1local-r1b-20261208T2104Z` also stopped before its D2 window: audit found expected simulated outage retry outcomes were omitted from the retry completion counter. It completed only the pre-window cold probes and part of warm-up, then was marked INCONCLUSIVE. Raw CSV (11,071 bytes, SHA-256 `48979dcd6fc6a7b66b52cee099deeaedd3f9aa883f500c33c27708f228138a94`) is stored in the same owner-only Library. Safe checkpoint: `evidence/d2-s-r1b-prewindow-inconclusive.json`. The current runner now counts every retry outcome, including expected injected failures; preflight also verifies that exactly six of the ten scheduled retry offsets fall inside minute 5–6. A new series ID is required.

Attempt `D2-S-D1local-r1c-20261208T2107Z` completed 121 deliveries, the six expected simulated DB-fault retry outcomes, and 100 successful result reads. It failed on the first permission action because the dispatcher assumed a `target` field although permission actions carry `role`; the 20 permission checks and remainder of the 1,200-second window did not complete. It is INCONCLUSIVE, not a repeat. Raw CSV (154,471 bytes, SHA-256 `385c8df6001c8e2f55a10dd323b634b3d98e39e36d83c656bc42e9e56a898606`) was copied to the owner-only Library. Safe checkpoint: `evidence/d2-s-r1c-inconclusive.json`. The current revision fixes role action dispatch and preflight now rejects malformed permission action shapes before a series can start.

## D2/S local SQLite repetition completed

Series `D2-S-D1local-r1d-20261208T2133Z` completed its required pre-window cold probes, 600-second/120-operation real warm-up, warm probes, and a continuous 1,200.000174-second D2 window. Runner source commit: `61b5250c4ab5d7d57a0cba08c1f76a2fc072d00b`; scheduler `heap-dispatch-v1` with retries based on each selected first actual monotonic attempt; Python 3.12.14, SQLite 3.53.1/module 2.6.0; runtime `D1_LOCAL_EMULATION` (Python SQLite).

D2 window: `21:44:04.548536Z`–`22:04:04.648277Z`; 1,200.000174 s. Live gate passed (3 effective CPUs, 8 GiB memory limit, 5,433,339,904 bytes free). All 19 per-minute resource observations passed. The schedule had 121 deliveries: 100 unique, 10 duplicates, 1 same-key conflict, and 10 retries on only indexes 95–99 at +5/+30 s from their actual first attempts. Exactly six retry attempts landed in the minute 5–6 mock outage and were recorded as expected simulated DB errors. All 100 result reads and 20 permission checks passed; unexpected errors/mismatches 0.

Expected/actual/restored full canonical state SHA-256: `9972be3d79672fac06f3d793766d0f775f6c39d5cc9b1f7c984f05789e862a8c`; one conflict quarantined, metadata and authority/revocation vector passed. Latency percentiles were kept by D2 operation class: DELIVERY n=121 p50 4,502,266 ns, p95 11,257,590 ns, p99 15,397,635 ns; READ n=100 p50 280,760 ns, p95 3,029,915 ns, p99 28,530,303 ns; PERMISSION n=20 p50 289,768 ns, p95/p99 null (n<100). Physical statement counts remain uninstrumented/null; local SQLite does not measure provider network, CPU/quota or cold-path properties.

Manifest SHA `68081bdf3d83f8336f30d20b5e55d7485abd2337af2d07834c7347e5b76b0eb8`; trace SHA `46e0711387d9376c46c0ca6300eea4def8596e2a3c3d7705830e0bde52ff63a6`; raw CSV 164,198 bytes, SHA-256 `d142cf5001bd1aecd003f0c3ce227649b9fb954c388e5f54e0b8b90ec7fc63db`. Existing owner-only Library upload receipt confirms the same byte count and SHA. Safe summary: `evidence/d2-s-d1local-r1-summary.json`.

The detached process channel closed after the durable result summary had status `SERIES_COMPLETE`, while its checkpoint was subsequently rewritten to `INCONCLUSIVE`; the precise post-summary exception was not retained. Raw CSV and summary were independently rechecked against the exact counts, duration, state/oracle/restore hashes, metadata, authority vector and all resource samples. The checkpoint now preserves `previous_checkpoint_status=INCONCLUSIVE`, sets `checkpoint_reconciled=true`, and records the audit basis. The runner now treats a closed stdout pipe after durable writes as non-fatal. This is **one complete local D2/S repetition (1/3)**, not scenario PASS or overall benchmark PASS.

## Runner version comparison

Historical uniform runs r1, r2 attempts, the old uniform r3 control, and corrected r2c used the same Python SQLite runtime: Python 3.12.14, SQLite 3.53.1, sqlite3 module 2.6.0, Linux 6.18.64 x86_64/glibc 2.41. r1/r2/old-r3 used the pre-fix runner source at `aa3cb45cc054cd79d327f43f354713971d5733f1`; corrected r2c used `7176d5bdb784a94f54a94375d59380a750f76e07` with scheduler `deadline-aware-next-due-v1`. The change bounds waits by the next command/poll deadline. It corrected the final-slot delivery: r2 attempts had 1,032/1,033 P-30x commands; r2c delivered 1,033/1,033. This is a scheduling correction, not an adapter/runtime change and not a protocol change.

The protocol skew r3 run used runner source commit `a3c988ad55db2f51e098df05f903dbab42208dce`, scheduler `deadline-aware-next-due-v1`, and the same Python/SQLite/Linux versions. Its trace has the required 80/20 skew, so its latency values are a separate profile; no latency delta is attributed to runner-version changes by comparing those percentiles to uniform r1/r2c.

D2/S r1d used runner source commit `61b5250c4ab5d7d57a0cba08c1f76a2fc072d00b`, scheduler `heap-dispatch-v1` with retry deadlines measured from each selected key's actual first monotonic attempt, and the same Python/SQLite/Linux runtime. The scheduler changed from P/S deadline polling to a due-time heap for the D2 event schedule. There is only one completed D2 repetition, so this records the scheduler/runtime identity and no cross-version performance effect is inferred.

A D2/S deterministic manifest and schedule builder are present in the current harness, with 100 unique deliveries, 10 duplicates, one conflict, 10 retry deliveries (5 selected keys × 2), 100 result reads, 20 permission checks, a local SQLite fault window at minutes 5–6, and a 1,200-second real window. D2 attempt `D2-S-D1local-r1-20261208T2052Z` was stopped during startup after a dispatcher audit found that it would schedule retries for all 100 events. It is INCONCLUSIVE and not used as a repeat. The raw rows and hash are preserved separately. The runner has now been corrected to schedule retries only for indexes 95–99, with a preflight assertion for exactly five selected events × two offsets; a new ID is required for any measurement.

# MAD-02.1.3 · P/S run checkpoint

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

## First complete P/S series

The live resource gate passed immediately before launch: 3 effective CPUs, 8 GiB memory limit, 5,472,051,200 bytes free scratch, 256 MiB reserve, 256 MiB estimated scratch for P/S. Runner CPU affinity, memory and scratch ceilings were active. The runtime was `D1_LOCAL_EMULATION` (Python SQLite), not Cloudflare D1/Workers.

Series `P-S-D1local-r1-20261208T1420Z` completed on 2026-12-08. Warm-up: 600.000757 s from `14:21:06.076428Z` to `14:31:06.077188Z`. P-10x: 300.001813 s from `14:31:06.090986Z` to `14:36:06.092803Z`. P-30x: 30.006158 s from `14:36:06.092916Z` to `14:36:36.099079Z`. Every phase completed inside its window; failures and resource stops were zero. P-10x submitted all 3,437 commands and six scheduled mock polls; P-30x submitted all 1,033 commands. Polls were F08×2, F12×2, F18×2. Both cold and warm probes had the exact 2+2+2+2+2 mix.

Expected canonical state, observed state, and an independently restored copy all have SHA-256 `3e2eaff1ec680eb77b8b9b44162eaa876bae0abb68811774180793c3cef3d308`. The adapter statement counters are instrumented; unsupported provider and cold-path metrics remain null/INCONCLUSIVE. Raw CSV SHA-256 is `413e21b6f2db310b5cad4cd86b3e84ed4e8f4990ee829065433d1553d28c08ce`; raw rows and full summary are not committed to public GitHub. The raw CSV was also copied to the existing owner-only `MAD Community Core` Space Library. Its upload receipt confirmed 2,159,089 bytes and the same SHA; the sharing snapshot found no direct or inherited grants. The local `/tmp` copy remains ephemeral. See `evidence/p-s-d1local-r1-summary.json`.

One complete series is evidence for this local emulation only. It is not an overall PASS: baseline plan requires 3/3 repeats, so r2 and r3 remain outstanding. Provider properties are unmeasured, and provider account-level access remains blocked. No provider requests were made.

## Repetition 2, attempt 1

Series `P-S-D1local-r2-20261208T1902Z` used the same trace and seed with repetition metadata 2. Live resource gate passed (3 CPUs, 8 GiB memory ceiling, 5,466,644,480 bytes free). Warm-up completed 600.000404 s (`19:02:27.055169Z`–`19:12:27.055577Z`); P-10x completed 300.011934 s (`19:12:27.061035Z`–`19:17:27.072979Z`) with 3,437 commands and six polls; P-30x ended after 30.004248 s (`19:17:27.073226Z`–`19:17:57.077478Z`) with 1,032/1,033 commands. There were zero operation failures or resource stops, but the command-count gate failed. Status is **INCONCLUSIVE**, not a complete repeat. Expected/actual/restored state hashes matched `3e2eaff1ec680eb77b8b9b44162eaa876bae0abb68811774180793c3cef3d308`; metadata and authority checks matched. Manifest SHA is `8e0f4a6c39c29997753e86823d391a0a33bfcbd3d36004d1ed5d24e932ad8b08`, trace SHA `a9038bcfb42a8c3fb479bb758ba3403289fd29c81cb81ab0f4665982148368ec`, raw CSV SHA `232fb72d34af1564f062382298fcf74877af9a3dba192665c1a69fe640d4f6d3`. The exact raw CSV is saved in the same owner-only Space Library and upload SHA/size were verified. The safe synthetic summary is `evidence/p-s-d1local-r2-attempt1-summary.json`.

## Repetition 3

Series `P-S-D1local-r3-20261208T1919Z` completed with repetition metadata 3. Live resource gate passed (3 CPUs, 8 GiB memory ceiling, 5,461,319,680 bytes free). Warm-up: 600.001189 s (`19:19:38.793735Z`–`19:29:38.794943Z`); P-10x: 300.000450 s (`19:29:38.802312Z`–`19:34:38.802768Z`) with 3,437 commands and all six polls; P-30x: 30.004647 s (`19:34:38.802838Z`–`19:35:08.807488Z`) with 1,033 commands. Both windows completed inside limits, no errors/resource stop. Expected, actual, and restored state hashes match `3e2eaff1ec680eb77b8b9b44162eaa876bae0abb68811774180793c3cef3d308`. Manifest SHA `8e0f4a6c39c29997753e86823d391a0a33bfcbd3d36004d1ed5d24e932ad8b08`; trace SHA `a9038bcfb42a8c3fb479bb758ba3403289fd29c81cb81ab0f4665982148368ec`; raw CSV SHA `b0eaef9487de382ccd5633d6f8092af5b164c82e1a3050ac77d6f3eff8888b46`. The private Space Library upload receipt confirmed 2,170,624 bytes and the same SHA. See safe synthetic summary `evidence/p-s-d1local-r3-summary.json`.

Before the corrected scheduler run, completed full P/S repetitions were **2/3** (r1 and r3). Repetition 2 attempts 1 and 2 remain INCONCLUSIVE at 1,032/1,033 commands in P-30x. They are not stitched; the corrected repetition-2 run is recorded below.

Repetition 2 attempt 2, `P-S-D1local-r2b-20261208T1936Z`, used the same fixed trace. Warm-up completed 600.003658 s (`19:36:42.430737Z`–`19:46:42.434424Z`); P-10x completed 300.001401 s (`19:46:42.444206Z`–`19:51:42.445611Z`) with 3,437 commands and six polls; P-30x completed its real 30.004596 s window (`19:51:42.445746Z`–`19:52:12.450346Z`) but submitted 1,032/1,033 commands. State and metadata hashes matched; no operation failures or resource stops. Manifest SHA `8e0f4a6c39c29997753e86823d391a0a33bfcbd3d36004d1ed5d24e932ad8b08`, trace SHA `a9038bcfb42a8c3fb479bb758ba3403289fd29c81cb81ab0f4665982148368ec`, raw SHA `1ccc2133ac315087e4abcce6e72e71b4ab85622fd4be9d671413efe10e85793d`. The private Library copy was confirmed at 2,175,790 bytes. Safe summary: `evidence/p-s-d1local-r2-attempt2-summary.json`.

The repeated one-command shortfall exposed a scheduler issue, not an adapter error: `timed_phase` could sleep up to 50 ms while the 1,033-command/30-second cadence is about 29 ms, crossing the final due slot. The runner now bounds waits by the next command/poll deadline. Protocol windows, planned commands, counts, and stop conditions are unchanged. Both inconclusive attempts remain retained and do not count toward 3/3.

## Repetition 2, corrected scheduler

Series `P-S-D1local-r2c-20261208T1954Z` verified the wake-up correction. Live resource gate passed (3 CPUs, 8 GiB memory ceiling, 5,450,641,408 bytes free). Warm-up: 600.003035 s (`19:54:50.365177Z`–`20:04:50.368244Z`); P-10x: 300.000762 s (`20:04:50.382040Z`–`20:09:50.382805Z`) with 3,437 commands and six polls; P-30x: 30.004792 s (`20:09:50.382928Z`–`20:10:20.387724Z`) with all 1,033 planned commands. No failures/resource stop. Expected, observed, and restored state hashes match `3e2eaff1ec680eb77b8b9b44162eaa876bae0abb68811774180793c3cef3d308`; metadata/authority, poll and probe counts match.

Manifest SHA `8e0f4a6c39c29997753e86823d391a0a33bfcbd3d36004d1ed5d24e932ad8b08`; trace SHA `a9038bcfb42a8c3fb479bb758ba3403289fd29c81cb81ab0f4665982148368ec`; raw SHA `1b80aa5e01e8fb60c04450a072d1456e1162863585bf2026ea5d396f9531de29`. The private Space Library upload confirmed 2,176,634 bytes and the same SHA. Safe summary: `evidence/p-s-d1local-r2c-summary.json`.

The local D1-emulation P/S run has two complete uniform repetitions (r1/r2c, 2/2) and one complete required skew repetition (r3, 1/1). The old uniform r3 is retained as a factual **NON-PROTOCOL CONTROL**, not counted toward the protocol. D2/S has one complete local repetition (r1d, 1/3); the earlier r1/r1b/r1c attempts are INCONCLUSIVE and excluded. The aggregate verdict remains **INCONCLUSIVE** because local SQLite emulation does not provide Worker/provider, cloud cold-path, quota, network, or other unavailable telemetry, and other required series/repeats remain outstanding. No overall benchmark PASS is claimed.

## D2/S repetition metadata correction

After reviewing the r1d evidence, the runner was found to hard-code `repetition: 1` in its result and expose no repetition option. No prior D2/S evidence was rewritten. The correction adds required CLI `--repetition {1,2,3}`, validates the matching `D2-S-D1local-rN-...` measurement ID, and carries the index through each CSV row, checkpoint, and summary. `build_d2_trace(repetition)` now generates an index-specific manifest; r1 remains byte-identical, while r2/r3 manifests are checked against the deterministic generator and must match r1 in every field other than the repetition index. This changes only identification and validation; event contents, seed, schedules, retry/fault behavior, 600-second warm-up, probes, 1,200-second D2 window, resource limits, and stop/acceptance conditions are unchanged. Metadata preflight is functional validation and is not a measurement series.

Functional preflight passed with verified repetition set `[1,2,3]`, 121 deliveries (100 unique / 10 duplicates / 1 conflict / 10 retry deliveries), 100 reads, 20 permission checks, six retry attempts in the simulated minute-5–6 fault interval, independent oracle/quarantine and isolated-copy recovery checks, authority/revocation vector, and zero measurement series/provider requests. Common required protocol parameters hash to `b5ba8cb00fd062133ee536a3615cb1213fc918f02df5dd8cd2ad410bd6eaa36b`. The r1 manifest was not modified (SHA-256 `68081bdf3d83f8336f30d20b5e55d7485abd2337af2d07834c7347e5b76b0eb8`); r2 manifest SHA-256 `1581026c9b6fd1308afe84f9b06d3789b6450320f5b2a004d85fa50e8c813255`; r3 manifest SHA-256 `f554bd298d5f8aad5ccb81d424a065b9397edba19637567cf10caaf5dc179462`. A negative metadata check with r2 series ID and `--repetition 3` was rejected before creating the live resource gate or starting a series.

## Measurement status and resume

Full P/S duration is real 600 s warm-up plus 300 s 10× and 30 s 30× load, with both 10-probe batches. No accelerated clocks are used. The runner refuses a reused series ID; any interruption is INCONCLUSIVE and a later run starts a new complete ID.

For r2/r3, use this same branch and local runtime, repetition numbers 2 and 3, and a new series ID per repeat. Run the live resource gate before each; never resume or stitch an interrupted window. Save each complete raw CSV to the same owner-only Space Library and verify the receipt SHA. Keep raw rows out of public GitHub. Local `/tmp` copies may disappear if the Cloud workspace changes; the verified Library copies remain available.

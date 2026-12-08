# MAD-02.1.3 synthetic benchmark · interim evidence

**State:** harness prepared; functional smoke checks completed; no performance measurement series run. Overall comparison: **INCONCLUSIVE**. This report is pinned to repository baseline `ca8959c112b356a60b83f644268b470789654e09`.

## Gate and scope

Owner authorization to begin MAD-02.1.3 was supplied in the task instruction. The accepted plan's pre-run gates remain controlling. Dot's separate provider preflight and verifiable statement that the harness passed, isolation is proven, Free plan/quota remaining are confirmed, and billing risk is excluded have not been provided in this session. Accordingly there were **zero provider requests**, no provider account connection, no provisioned resources, and no cloud measurement series. No changes to protocol, WBS, product, CI/workflows, Dev/Production, MAD 2.2 or MAD 2.2 evidence were made.

The exact SHA was checked out detached. Documents read at that baseline: `AGENTS.md`, `docs/roles/Data-Core.md`, `docs/roles/QA-DevOps.md`, `docs/MAD-02.1.3-BENCHMARK-PLAN.md`, `docs/MAD-02.1.1-ACCESS-PATTERNS.md`, `docs/MAD-02.1.2-INFRASTRUCTURE-LIMITS.md`, `PRODUCT.md`, `CONSTITUTION.md`, `DATA_MODEL.md`, and `docs/INDEPENDENCE_REVIEW.md`.

## Environment and provenance

| Item | Observed value |
|---|---|
| Cloud environment | Selected Codex Cloud environment, ID ending `...a8be`; status running/connected at 2026-12-08T13:33:33Z |
| Repository HEAD before work | `ca8959c112b356a60b83f644268b470789654e09` |
| Python | 3.12.14 |
| Node | v24.22.3 |
| Docker CLI/daemon | Present and responding |
| SQLite | Python stdlib sqlite3 available |
| PostgreSQL client/driver | `psql`, psycopg and psycopg2 unavailable |
| Monotonic timestamp at observation | 142415783919 ns |
| Network | Cloud environment reported unrestricted; harness provider-network mode is disabled by default |

A Docker pull of `postgres:17-alpine` was attempted solely for local PostgreSQL functional support. The pull did not complete during the available command session and was interrupted; no container was created or left running. No vendor endpoint or account was contacted. Thus Neon-as-PostgreSQL functional checks remain **INCONCLUSIVE** in this session. This image fetch is not a provider benchmark and makes no claim about Neon.

The runtime supports local short commands, but no documented guarantee was found for a single uninterrupted 24 h command surviving runner/session detachment. Therefore no N series (24 h plus separate 30 min warm interval) was started. The protocol's 336 h contour limit is not evidence that an individual 24 h process is restart-safe. Do not compress, fake-time, or join intervals.

## Harness gate and functional checks

`harness.py` creates fixtures from seed `21011`, anchor `2026-12-01T00:00:00Z`, with the plan's record counts for S/M/L. It creates a separate oracle from fixture rows/rules, not adapter output. The local adapter labels explicitly distinguish D1 emulation and Turso-compatible runtime. Network-provider calls are absent from all code paths.

At 2026-12-08T13:33:33Z, monotonic start `142415783919 ns`, functional checks completed after `352210531 ns` (reported harness duration; wall time rounded to subsecond). Functional outcomes:

| Check | Outcome |
|---|---|
| S/M/L fixture determinism and declared match counts | PASS, smoke only |
| Independent oracle: canonical match count, unknown result preservation, known counts, dedupe/conflict, provenance, fixed authority/revocation vector | PASS, smoke only |
| `D1_LOCAL_EMULATION` SQLite put/read/snapshot call | PASS, functional only; not D1 or performance evidence |
| `TURSO_LOCAL_LIBSQL_COMPAT` SQLite-compatible put/read/snapshot call | PASS, functional only; not Turso or performance evidence |
| Neon PostgreSQL runtime | INCONCLUSIVE, runtime/driver unavailable |
| Harness timing series | 0 |
| Provider requests / accounts / resources | 0 / 0 / 0 |

Fixture whole-object SHA-256 values:

| Scale | SHA-256 |
|---|---|
| S | `fc776b25bdf46f322964470335220889a3cb9594029a1685e90843d34b3bfb8c` |
| M | `59fccbc3192a5f909febd2d13f22d20058b445731aa5b3f09b8faa684525662c` |
| L | `7692454110e73f93985181b88bbef17c1e7b0c7da2fdc6e5e7930eb9452059d0` |

Functional tests are not series repeats and do not count toward the 3 repeats/scenario/scale/candidate/contour.

## Matrix at interim handoff

| Candidate/runtime | Local functional | Local measurements | Provider contour |
|---|---|---|---|
| D1 / SQLite emulation | PASS smoke; emulation label required | INCONCLUSIVE, no series | INCONCLUSIVE, Dot gate not present |
| Turso / libSQL-compatible runtime | PASS smoke; compatible-runtime label required | INCONCLUSIVE, no series | INCONCLUSIVE, Dot gate not present |
| Neon / PostgreSQL | INCONCLUSIVE, PostgreSQL runtime unavailable | INCONCLUSIVE, no series | INCONCLUSIVE, Dot gate not present |
| Overall protocol | **INCONCLUSIVE** | No scenario PASS/FAIL claims | No provider evidence |

This is a runtime/harness smoke matrix, not the plan's 54-series-per-candidate result matrix. No accepted series, counts, windows, budgets, or verdict thresholds have been changed.

## Raw measurements

There are no performance raw measurements: no series was started. The only timing datum is the functional smoke command duration above; it must not be presented as latency, throughput, resource, recovery, or provider data.

## Resume and evidence preservation

1. Confirm the checkout baseline and current harness/report checksums before continuing.
2. Run the functional command from the README; require the local gate and integrity checks to pass.
3. Continue only the next complete protocol series in the same live session or another verified session. Record a new UTC start/end, monotonic start/end, baseline, runtime/version, series ID, scale and counters before each series. If a continuous window is interrupted, mark that ID INCONCLUSIVE; any retry gets a new ID and a complete window.
4. Do not start provider measurement until Dot's separate gate statement is verifiable. Do not connect accounts or create cloud resources here.
5. Save safe synthetic evidence atomically before and after each allowed series; include SHA-256. Never export raw logs, credentials, internal service paths, or nonsynthetic records to public GitHub.

Current files are in the exact-baseline workspace under `benchmarks/mad-02.1.3/`; the smoke fixture files were generated in `/tmp/mad213-fixtures` and are disposable synthetic outputs. No long-running benchmark process is active. Docker daemon remains available; no harness/runtime container is running.

## Limitations

The functional oracle's authority vector is a fixed synthetic check, not a complete implementation of every product authorization role. Local emulators cannot substantiate vendor CPU, cold starts, network latency, provider quotas, prices, cloud backup semantics, or availability. No stack is selected and FG-01–FG-07 remain open. MAD-02.1.4 has not begun.

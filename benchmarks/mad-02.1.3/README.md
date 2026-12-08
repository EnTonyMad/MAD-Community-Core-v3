# MAD-02.1.3 synthetic benchmark harness

Status: isolated synthetic harness preparation on baseline `ca8959c112b356a60b83f644268b470789654e09`. No provider accounts, credentials, live sources, cloud resources, or external requests are used. This is not a stack decision and does not close any FG item.

## Evidence and gate

The accepted protocol is `docs/MAD-02.1.3-BENCHMARK-PLAN.md` at the pinned baseline. Scenario sizes, repeats (3), operation counts, windows, budgets, stop conditions, and verdict definitions are treated as immutable. The plan requires 54 series per candidate per contour; N is a real continuous 24 h plus separate 30 min warm segment. Never compress time or concatenate disjoint windows.

Provider measurements are blocked pending a separately verifiable Dot statement that the harness passed its gate, sandbox isolation is proven, Free plan and remaining quota are confirmed, and billing risk is excluded. No such statement was available here. Cloud preflight is owned by Dot and has not been duplicated.

## Runtime honesty

* D1 is represented only by a local SQLite emulator, explicitly labelled `D1_LOCAL_EMULATION`; no D1 binding/API or Cloudflare account is used.
* Turso is represented only by a local libSQL-compatible runtime, explicitly labelled `TURSO_LOCAL_LIBSQL_COMPAT`; it is not Turso Cloud.
* Neon requires an isolated PostgreSQL runtime. Docker is present, but the runtime is not available in this workspace. Neon characteristics are `INCONCLUSIVE`; SQLite is never substituted for Neon.
* The repository checkout is at the exact baseline. This environment has a verified 336 h protocol ceiling, but a single 24 h continuous session is not yet proven restart-safe. Therefore N measurement series are not started here. Short independent series may be run only after the local gate, with each series kept whole.

## Files

`harness.py` generates the deterministic S/M/L fixture, manifests and SHA-256, builds the independent canonical oracle from source fixture/rules, provides three separately labelled adapters, executes short functional checks, and stores resumable checkpoints. Outputs are synthetic only. Provider network access is disabled by default.

Run functional checks:

```sh
python3 benchmarks/mad-02.1.3/harness.py functional
```

Generate fixtures:

```sh
python3 benchmarks/mad-02.1.3/harness.py generate --scale S --out work/mad-02.1.3/fixtures
```

Checkpoint files are atomically replaced under the chosen output directory. Resume only the next whole series; an interrupted continuous series is INCONCLUSIVE and a retry gets a new series ID. Do not treat the functional checks as measurement repetitions.

## Result status at handoff

No measurement series have run. No cloud/provider operation is active. Full benchmark status is `INCONCLUSIVE` until required series, telemetry, and the provider gate exist. See `REPORT.md` for environment findings and evidence.

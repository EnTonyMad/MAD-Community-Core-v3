# MAD 3.0 Architecture

Status: proposed technical baseline.

## Shape

```text
apps/api (Hono on Workers) ── contracts ── modules/* (vertical business slices)
apps/web (React + Vite) ── OpenAPI ── API
packages/contracts (OpenAPI and event schemas)
packages/kernel (module registry, event dispatch, ports only)
packages/infra-cloudflare (D1, clock, event persistence adapters)
tools/builder (Python deterministic inventory/build helper)
```

Modules register through a composition root. Domain code does not import Hono, React, Cloudflare, or another module. A module exports a manifest, routes via an API adapter, event subscriptions, and migration ownership metadata.

The architecture is designed independently of MAD 2.2. The old repository is evidence only; no legacy module, branch, schema, or architectural dependency is used as the v3 template. New behavior requires an approved v3 spec. Reuse of an individual legacy component requires formalized behavior, independent review, provenance, rationale, and new v3 tests. Legacy data requires validation and normalization before canonical storage.

## Decisions

| Choice | Reason | Boundary/constraint |
|---|---|---|
| TypeScript | Shared language for Worker, browser, contracts and tooling ecosystem | Strict mode; no `any` at module boundaries |
| Hono | Small Web-API-oriented router suited to Workers | HTTP adapter only |
| Cloudflare Workers | Matches proposed operating model and avoids a separately managed server | No deployment or paid resource in this prototype |
| D1 / SQLite | Relational consistency and local SQLite-compatible testing with minimal infrastructure | One database; module-owned tables; SQL migrations |
| React + Vite | Common component UI and fast static build | UI is an API client; no direct D1 access |
| Python builder | Explicitly requested lightweight inventory/build utility | Standard library only; no second runtime service |
| In-process event dispatcher | Demonstrates modular event contracts without adding a broker | Replaceable port; durable delivery/outbox is unresolved for production |

## Data and event flow

HTTP request → Hono adapter → module use case → module-owned repository port → D1 adapter. Use cases emit versioned events to the event port. The prototype dispatcher isolates handler errors and deduplicates event delivery by `(event_id, handler_id)` in an in-memory store. Production durability, retry policy, and transaction/outbox semantics require approval/design before launch.

## Open decisions

See ROADMAP.md: Workers/D1 operational limits, authentication, durable events, database ownership governance, deployment environments, and supported API versions.

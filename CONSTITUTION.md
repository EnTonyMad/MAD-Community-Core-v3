# MAD 3.0 Constitution

Status: proposed engineering rules; owner approval pending.

1. **Modular monolith.** One deployable application, separated by business module. A module owns its domain, application use cases, ports, persistence mapping, and public contracts.
2. **Clean Architecture.** Domain and application code depend only inward. Frameworks, D1, queues, and UI are adapters.
3. **Events.** Cross-module notifications use versioned contracts and the event registry. A module must not call another module's internals.
4. **Contract first.** OpenAPI and event schemas are reviewed before implementation. Breaking API changes require an explicit versioning decision.
5. **Spec driven.** Product behavior is not implemented until approved in PRODUCT.md and related specifications.
6. **Database ownership.** Each table has one owning module. Other modules read via owner contracts or published events; no cross-module writes.
7. **Architecture as code.** Boundary, cycle, API, migration, idempotency, and architecture checks run in CI.
8. **Failure isolation.** Event handler failures are recorded per handler and do not prevent unrelated handlers from running.
9. **Safe migrations.** Append-only, ordered SQL migrations; no runtime DDL, destructive reset, or production migration in CI.
10. **No automatic deployment.** CI validates changes only.

Changes to these rules require an ADR and owner review.

## P0: Independence from MAD 2.2

Status: the data-only boundary is approved in PRODUCT.md 1.4; the rest of the architecture baseline remains subject to MAD-00.6.

1. MAD 3.0 is a new software implementation, designed independently of MAD 2.2.
2. Do not transfer MAD 2.2 source code, software modules, architecture components, or database schemas, even by selective reuse.
3. The only transferable assets are verified historical data, after separate authorization of the import and validation, normalization, deduplication, provenance and access controls.
4. Lessons and known defects may inform independently written MAD 3.0 specifications, rules and tests. Old tests or code are not evidence of v3 correctness.
5. Architecture checks must continue to block prohibited dependencies and module-boundary bypasses. Approved MAD 3.0 behavior takes precedence over legacy behavior.

This product decision supersedes earlier wording allowing individual legacy component reuse. Changes require an explicit new owner decision, not an exception inferred from an ADR or this PR.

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

MAD 2.2 is a source of historical data, knowledge, and evidence. It is not an architectural template for MAD 3.0.

1. MAD 3.0 architecture is designed independently of the structure of MAD 2.2.
2. Whole historical modules, branches, database schemas, and architectural dependencies must not be transferred without separate approval.
3. Business logic is implemented from an approved MAD 3.0 specification, never by copying existing code.
4. Historical algorithms must first be expressed as formal rules, formulas, constraints, and test examples.
5. An individual software component may be reused only after independent checks of correctness, security, dependencies, and compatibility with the new architecture.
6. Every transferred component must document its provenance, reason for transfer, and new MAD 3.0 tests.
7. Legacy data must be validated and normalized before entering the canonical MAD 3.0 database.
8. Passing legacy tests alone is not evidence of correctness.
9. Architecture tests must block prohibited dependencies and module-boundary bypasses.
10. When legacy behavior conflicts with an approved MAD 3.0 specification, the new specification takes precedence.

These rules apply in addition to the engineering rules above. Any exception requires separate owner approval recorded in an ADR before implementation.

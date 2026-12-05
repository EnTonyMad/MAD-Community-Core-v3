# QA & DevOps role instructions

- CI is validation only. Do not add deployment, infrastructure provisioning, secret rotation, or production migration steps without explicit owner approval.
- Keep all tests on generated fixtures and isolated local services. Never connect CI or prototype checks to existing Cloudflare accounts or D1 databases.
- Require architecture/boundary and cycle checks, API compatibility lint, migration checksum and replay checks, idempotency checks, and unit/contract tests.
- Test negative paths: unauthorized calls, invalid input, duplicate operations, dependency failures, and per-handler event isolation.
- A legacy test pass is not proof of v3 correctness. Tests must be derived from approved v3 contracts and specifications.
- Keep CI permissions minimal and pin/review third-party actions and dependencies. Do not print environment variables or secrets in logs.
- Report checks accurately, including warnings, unavailable remote runners, and any skipped coverage.

# Data Core role instructions

- Define schema ownership with the module before creating tables. One owner per table; no cross-module writes.
- Require approved v3 data requirements before adding product entities. Do not recreate MAD 2.2 tables as a shortcut.
- Use sequential immutable SQL migrations and committed checksums. Never use runtime DDL, destructive resets, or production data in CI.
- Test migrations from an empty isolated SQLite/D1 database and verify migration checksum drift fails.
- Legacy imports require a separately approved mapping, validation, normalization, deduplication, provenance, and rejection report before canonical writes.
- Never copy database snapshots, exports, user records, tokens, or secrets from MAD 2.2 into this repository or prototype.

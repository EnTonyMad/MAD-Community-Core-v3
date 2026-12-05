# MAD 3.0 Data Model

Status: provisional technical model; no product entities approved.

## Rules

- Domain entities are not inferred from legacy tables.
- Every table must have exactly one owner module recorded in `modules/<name>/module.json` and its migration directory.
- Cross-module foreign keys are discouraged: use stable opaque identifiers and owner contracts to avoid shared-schema coupling.
- Migrations are immutable, sequential SQL files, named `NNNN_description.sql`. Apply only in local/test environments until an owner-approved release procedure exists.
- Migration ledger: `schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`; a previously applied version with a different checksum is an error.
- Each migration must be tested from an empty database and, where relevant, from the immediately preceding schema. Production data is never used by prototype checks.
- Data retention, deletion, personal data classification, backup, and import rules remain unresolved.

## Prototype tables

`event_receipts` is an infrastructure-owned demonstration table (not product data): `(event_id, handler_id)` composite primary key, payload checksum and completion timestamp. Production shape and transaction strategy remain open.

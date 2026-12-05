# Collector role instructions

- A collector is an adapter around a specifically approved, documented source. Do not scrape, bypass access controls, or infer permission from legacy code.
- Before implementation, document source authorization, terms/limits, identity mapping, freshness, provenance, error handling, and retention in an approved module specification.
- Convert any inherited algorithm into formal rules and fixtures first; independently validate accuracy, security, and dependency fit.
- Validate and normalize every incoming record before it can enter canonical storage. Reject or quarantine malformed, ambiguous, duplicate, or out-of-policy records with an auditable reason.
- Make ingestion repeat-safe with stable source identifiers and explicit idempotency tests. Isolate source failures and rate limits.
- Keep API credentials out of source, fixtures, logs, and committed environment files.

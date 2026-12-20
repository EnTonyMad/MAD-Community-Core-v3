# Roster import contract proposal — not approved

This is a design prompt only. It does not authorize import, create a source mapping, or approve a migration.

Before any roster transfer, approve: (1) the canonical source and evidence rules for stable person identity, role, current membership, and Steam links; (2) membership-period ownership, interval precision, evidence, overlap/conflict handling, and repeat-join semantics; (3) a privacy-reviewed suppression rule that prevents a deleted identity from being reintroduced, including retention and matching semantics; and (4) replay/conflict behavior and who may resolve held rows. No legacy row, date, Steam link, tombstone, or person reference may be inferred by this proposal.

Until those decisions exist, offline preflight may classify normalized synthetic candidates only and must produce no writes. Current `active`/`former` status is not a substitute for membership history, and an unverified suppression check is not proof that re-entry is allowed.

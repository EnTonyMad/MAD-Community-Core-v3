# Roster import contract proposal — not approved

This is a design prompt only. It does not authorize import, create a source mapping, or approve a migration.

Before any roster transfer, approve: (1) the canonical source and evidence rules for stable person identity, role, current membership, and Steam links; (2) membership-period ownership, interval precision, evidence, overlap/conflict handling, and repeat-join semantics; (3) a privacy-reviewed suppression rule that prevents a deleted identity from being reintroduced, including retention and matching semantics; and (4) replay/conflict behavior and who may resolve held rows. No legacy row, date, Steam link, tombstone, or person reference may be inferred by this proposal.

Until those decisions exist, offline preflight may classify normalized synthetic candidates only and must produce no writes. Current `active`/`former` status is not a substitute for membership history, and an unverified suppression check is not proof that re-entry is allowed.

## Proposed temporal shape for review — still not approved

The executable synthetic validator in `modules/community/src/roster-temporal-preflight.ts` exercises this shape without connecting it to a live writer or a migration:

```text
Person(personRef stable, identity evidence, current role + evidence)
MembershipPeriod(personRef, periodRef, start Bound, end Bound, start/end evidence)
Bound = Known(value, precision) | Unknown(evidence) | Open(evidence)
SteamLink(personRef, subject token, link status, evidence) [0..n]
SourceState(present | deleted, evidence)
Suppression(clear | confirmed | unknown | conflicted, evidence)
Evidence(ref, claim, provenance, observedAt)
```

Invariants exercised: each person retains one stable canonical reference; role and Steam links are separate from membership periods; `Unknown` date is not an open interval; repeated membership is a distinct period; confirmed comparable half-open intervals `[start,end)` do not overlap; an open end is allowed only for the final active period; every fact points to evidence with a synthetic provenance claim; an unconfirmed identity or Steam link, unknown/conflicted suppression, or deleted source without confirmed suppression is held. A deleted source is never converted into `former`. Confirmed suppression prevents replay as `skip-suppressed`. Output is sorted and repeatable and always has an empty writes tuple.

For a future privacy-reviewed suppression index, consider storing a versioned keyed digest (for example HMAC-SHA-256 over a domain-separated canonical provider+subject value) instead of a raw Steam subject. This is a design option only: it creates no key, digest, registry, retention rule, or lookup. No key-management facility or real subject is introduced here.

Required owner decisions before a real writer: approve authoritative source/claims and who can attest each; exact interval precision, timezone and boundary semantics, treatment of unknown dates, rejoin and overlap/conflict resolution; role authority and history/retention; what deletion suppresses, matching/false-positive behavior, retention and lawful restoration; protected digest key ownership/rotation and matching; and idempotency/replay, held-row resolution, audit and access policy. The present model and test do not answer these questions or permit real-data admission.

# Private roster bootstrap operator path

This is a private operator API. It adds no Worker route and writes nothing by default.

1. In the approved isolated runtime, supply the exact `DB` binding for `mad-30-data-isolated`, its verified D1 database ID, a trusted `RosterBootstrapTargetReadGate` that checks that ID and a current recovery checkpoint, and the existing trusted `current-roster-write` authorization port. Do not put credentials in a file, plan, command line, repository, or Preview.
2. Read the owner document, pinned snapshot, and the canonical private plan file outside the repository. Recompute the source and owner-document SHA-256 values from those exact bytes. The plan must match both sources.
3. Construct `D1RosterBootstrapTargetObserver(DB, readGate)` and call `executeRosterBootstrapPlan({db: DB, source, plan, ownerDocumentRef, sourceSnapshotDigest, target, targetObservation: observer})`. The omitted `mode` is `dry-run`: it performs the complete read-only target/schema/recovery observation and prints no identity rows. The write authorization port is not needed for this mode.
4. Only after the isolated target and recovery checkpoint are verified, invoke the same function with `mode: 'write'` and the existing trusted authorization port. The executor observes the target again immediately before authorization. The grant must bind the exact target ID, source, access revision, plan digest, owner-document digest, pinned-source digest, and observation digest. Missing, expired, mismatched, incomplete, or foreign evidence fails closed.

The observer runs its schema/count/identity reads in a single D1 batch and compares each result count with its count query. It treats schema errors, clipped results, dangling receipt/account links, unverified target IDs, and missing recovery evidence as unavailable, never as an empty database. The synthetic SQLite test is not proof of access to the remote binding or grant.

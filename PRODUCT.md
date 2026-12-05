# MAD 3.0 Product

Status: consolidated product proposal for MAD-01.1–01.6; owner approval required before product features.

## Known

The project is the next generation of MAD Community Core. This repository is a technical prototype, not a complete community product. The owner selected TypeScript, Hono, Cloudflare Workers, D1, React, Vite, and Python as the preliminary stack.

## Not specified

The following sections propose decisions for these topics. They are not approved until explicit owner acceptance; unresolved items are listed at the end. No feature requirements are inferred from the MAD 2.2 implementation.

## Approval gates

1. Approve product scope and personas.
2. Approve identity, roles, privacy and retention.
3. Approve data import and migration policy.
4. Approve visual direction and accessibility target.
5. Approve the API compatibility and release policy.

Until then, only architecture, contracts, and isolated technical demonstrations are in scope.


## MAD-01.1 — Product Definition (proposal, 2026-12-05)

Status: proposed for owner approval. This section does not authorize implementation, approve identities/permissions, or supersede the approval gates above.

### Purpose and audience

MAD Community Core is the digital home of the MAD gaming community: preserve its history, connect participants, and make verified collective and individual CS2 activity useful. It is not a general-purpose statistics service or a replacement for Discord.

Primary users: active members and community administrators. Secondary audiences: inactive/former members and candidates or visitors, subject to the later privacy and access decision. Public repository visibility does not imply public product data.

### MVP scope

| Direction | Minimum usable capability |
|---|---|
| Community | Current roster, member profiles, stable identity references and membership history |
| Match Center | Browse accepted MAD matches and inspect teams, results and available player statistics; explicitly distinguish unknown outcomes |
| Analyzer | Basic personal and community statistics over defined periods, based on documented formulas and accepted data |
| MAD Today | A compact entry point to recent matches, community information and verified summary statistics |

Supporting capabilities: minimum authorized roster and data administration; validation, deduplication and repeat-safe import; traceable data provenance; isolated test environments; access controls. Automated collection is a desired MVP capability subject to source feasibility and approval in MAD-01.3. No real data ingestion is authorized by this proposal.

Later candidates (not approved MVP scope): Discord presence and notifications, achievements, calendar, training, media, ideas and voting. Excluded from MVP: forum or chat replacement, monetization/store, native mobile app, broad multi-game support and a generic external statistics platform.

### Main user scenarios and acceptance examples

- A member opens a responsive roster, finds a profile, and can distinguish current and historical membership.
- A member browses verified matches and opens one to inspect its teams, score and available statistics. Unknown results and missing values remain unknown, not zero.
- A member views personal and community summaries; the same metric for the same dataset and period agrees across views.
- An authorized administrator reviews a candidate record and its provenance, sees validation or conflict reasons, and can repeat a permitted import without creating duplicate canonical records.
- A member opens MAD Today and reaches the relevant underlying match, profile or summary without needing to know the data source.
- Unauthorized access to restricted information or administrative operations is rejected according to the later approved access matrix.

### Proposed first slice and dependency order

Recommend a minimal Community Core identity/membership foundation plus a single end-to-end Match Center scenario on synthetic fixtures: browse accepted match, inspect details, display verified or unknown outcome. The first slice is to be formally selected in MAD-01.6, not here. Proposed expansion: safe import/collection, profiles and summaries, then MAD Today. Administration and QA evolve with each slice. Independent work requires stable approved contracts and explicit owner authorization.

### Success and measurement

- Data integrity: zero known duplicates in the accepted test/release dataset; repeat import does not change canonical counts unexpectedly.
- Correctness: documented reference examples reconcile source evidence, match detail and derived metrics; unavailable facts are not invented.
- Usability: approved primary scenarios work on mobile and desktop; accessibility target is decided in MAD-01.4.
- Security: no unresolved release-blocking defects or unauthorized exposure in accepted scope; exact permissions decided in MAD-01.2.
- History: accepted historical records remain traceable; migration coverage and reconciliation rules decided in MAD-01.3.
- Value: measure returning member usage and successful completion of core scenarios after authorized launch. No arbitrary engagement percentage, collection interval, coverage target or performance SLO until baseline measurement and source constraints are established.

### Dependencies

The remaining product packages are proposed below. Architecture acceptance remains separate. The proposed WBS is in PR #3 until merged.

MAD 2.2 is historical evidence only: no copied code, schemas or business rules without the constitution's review process. Product behavior requires a new approved specification. No paid infrastructure, production deployment or new engineering task is authorized by this document.


## MAD-01.2 — Identity, authorization and privacy (proposal)

### Domain rules

- A stable internal person identifier is independent of display name, external account, membership and permissions. A roster entry is not necessarily a login account. Support members without Steam; never fabricate identifiers.
- External account binding is unique per provider and account identifier at a given time. Account ownership must be verified for login or self-service linking; an administrator's roster mapping alone does not prove ownership. Steam is a candidate login provider; provider feasibility, recovery and a secure owner bootstrap require a technical decision. Discord login/integration is not required for MVP.
- Membership is an effective interval [start, end), with an open end for current membership; no overlapping intervals for one person. Unknown historical boundaries are explicitly unknown, not inferred from current roster. Inactivity and community rank are separate attributes. Leaving does not erase history; return creates another interval. Time is stored unambiguously; historical dates without sufficient precision remain uncertain.
- Nicknames are labels, never matching keys. Conflicting identities are quarantined, not auto-merged; authorized correction requires provenance, before/after audit, reversible mapping where feasible and recomputation of affected aggregates. External account reassignment cannot silently transfer historical statistics.

### Proposed access policy

Deny by default. Public: approved community description only; roster, avatars, matches and statistics members-only by default until explicit publication decision. Former members and candidates have no automatic member access. Nonmember opponents are shown only with approved minimized display information. No public raw IDs or raw source payloads.

| Capability | Guest | Active member | Editor | Data administrator | Owner |
|---|---|---|---|---|---|
| Approved public content | yes | yes | yes | yes | yes |
| Member-visible roster/matches/statistics | no | yes | yes | yes | yes |
| Edit own permitted display fields | no | yes | yes | yes | yes |
| Edit community content | no | no | yes | no | yes |
| Maintain roster, resolve data conflicts | no | no | no | yes | yes |
| Assign technical roles, approve sensitive changes | no | no | no | no | yes |

Technical roles are independently granted and revoked; editor/admin do not imply one another. Elevated permissions require active authorized account, explicit grant and server-side enforcement. Departure/revocation invalidates access on subsequent requests; privileged sessions revoked. Protect mutations against CSRF where applicable, validate ownership, use least privilege and audit privileged actions. Owner recovery and provider configuration require separate design; no secret or personal record in the repository.

### Proposed retention and handling

| Data | Default proposal |
|---|---|
| Accepted historical facts | Retain while justified for community history; review annually; redact or pseudonymize identity when required |
| Raw import evidence | 90 days after reconciliation, except documented unresolved disputes; preserve minimal provenance/checksum longer |
| Quarantine | 90 days, then authorized review or deletion; unresolved exceptions explicitly recorded |
| Security/administrative audit | 180 days, access restricted; exclude credentials and unnecessary payloads |
| Backups | Rolling 30 days; propagate deletion by expiry and reapply deletion markers on restore |
| Credentials/sessions | Minimum required lifetime, revoke on loss of access; never store plaintext tokens in logs |

These periods are proposed defaults, not a legal determination. Before real collection the owner must confirm applicable obligations, purpose/authority, provider terms, notice, access/correction/deletion procedure, retention and exceptions. Requests are verified and recorded; delete or pseudonymize where appropriate without falsifying match facts. Private evidence must not be committed to the public repository.

Acceptance examples: same nickname different persons; rename; leave/return; missing Steam account; unknown membership date; duplicate account link rejected; unauthorized reads/mutations rejected; role revoked; historical identity correction audit and recomputation; deletion/restore procedure.

## MAD-01.3 — Import, match semantics and migration (proposal)

CSStats is the preferred candidate, not an authorized source by this document. MAD 2.2 is read-only historical evidence. No scraping, access-control bypass, legacy database import or credentials until separately approved source specification documents permission, terms, identifiers, limits, coverage and failure handling. If no approved automated source is feasible, propose a permitted manual import fallback for owner decision rather than claiming automated MVP readiness.

### Match rules and evidence

- Scope: CS2 5v5 matches with at least two distinct confirmed MAD members at the time of play; exclude 2v2. Proposed inclusion counts across both teams; distinguish cooperative MAD matches (at least two confirmed members on one side) from split-side cases. Incomplete scoreboard does not by itself prove non-5v5: format and membership must have evidence. If scope cannot be established, quarantine pending review.
- Canonical identity: internal match ID plus unique (source, source match ID) reference. Repeated identical data is a no-op. Additional evidence may fill missing fields after validation. Cross-source similarity alone never merges records; require proven same match or reviewed mapping. Conflicting evidence remains traceable and does not overwrite accepted facts silently.
- Result is determined from verified final result and known team assignment, never from K/D, round count guesses or current membership. A draw requires confirmed final draw; surrendered matches need explicit final result evidence. Distinguish known team score from MAD outcome.
- For cooperative games with confirmed MAD members on exactly one side and verified final outcome, MAD outcome equals that side's outcome. If members are on both sides, use split/not-applicable for collective W/D/L; do not select a side arbitrarily. If team assignment, membership or final result is unresolved, outcome is unknown. Unknown and split are separate from losses and draws.
- Null means unavailable; zero means observed zero. Individual statistics are linked to verified participation; duplicate players within a match are quarantined. No invented K/D/A, rating, timestamps or maps.

### Metric definitions

| Metric | Definition |
|---|---|
| Accepted matches | Count distinct accepted canonical match IDs within selected period |
| MAD W/D/L | Count cooperative matches with verified outcome by category |
| MAD win rate | W/(W+D+L), null if denominator zero; show denominator and unknown/split counts separately |
| Player matches | Count distinct accepted matches with verified participation, filtered by requested membership scope |
| K/D | Sum known kills / sum known deaths over records with both fields; null if denominator zero; show sample coverage |
| Recent form | Same W/D/L rules over last up to 20 eligible chronological matches; explicitly show coverage and excluded outcomes |

All windows are half-open intervals; sort by verified match time and stable ID tie-breaker. Unknown dates are excluded from bounded time windows with coverage disclosure. Define map normalization, rating formulas and more metrics separately; do not mix incompatible ratings. Views must use same formula version, dataset and filters.

Synthetic acceptance examples: one-sided 13:8 MAD win; verified 12:12 draw; final score known but MAD side unknown => unknown; confirmed members on both teams => split; two members total but no cooperative pair => split, not W/D/L; 2v2 excluded; reimport same source ID => no extra match; two sources with conflicting score => review; missing kills => null, not zero; W=2,D=1,L=1,U=2,split=1 => 50% win rate over four known outcomes and seven total accepted matches.

### Migration pipeline and gates

Read-only inventory -> isolated raw evidence -> normalize -> validate -> resolve identity -> deduplicate -> quarantine/reconcile -> dry-run report -> explicit authorized canonical write -> recompute -> verify -> approved cutover. Raw evidence is private and retention-limited. Preserve source/version, source record reference, checksum, import batch, decision and provenance without leaking private data. Compare exact sets and counts, missing fields, conflicts, unknown outcomes, duplicates and metric examples. No production writes in CI. Require verified backup/restore, reversible cutover and owner approval before each real-data stage. Source remains unchanged; rollback does not discard newer writes without a documented recovery plan. No automatic deletion of legacy data.

## MAD-01.4 — Design, localization and accessibility (proposal)

See DESIGN_SYSTEM.md in this PR for proposed graphite/orange direction, mobile-first navigation, component states and acceptance. Original brand assets only after rights and owner approval. Russian initial UI proposed; localization-ready strings and locale-aware date/number display; UTC storage, user-local presentation. WCAG 2.2 AA is a proposed target, not a compliance claim.

## MAD-01.5 — Moderation, service levels and release policy (proposal)

- No member-generated public forum or chat in MVP. Editors maintain approved content, data administrators correct evidence with audit, owner grants roles. Provide a correction/report channel; no silent manipulation of match records.
- Distinguish stale/unavailable upstream data from zero activity; present last successful update and coverage. Measure source freshness, errors, request latency, resource consumption and successful core scenarios. Numeric SLOs, request budgets and collection intervals require measured feasibility and owner acceptance before release. No paid resources without approval.
- Version public API and event contracts; additive compatibility preferred, breaking changes require ADR and explicit migration/version policy. No undocumented compatibility promise for prototype APIs.
- CI validates only, except existing separate documentation Pages publication. Dev/staging/production isolated; only synthetic fixtures before approved data migration. Each application deployment requires explicit permission, exact commit, passed required checks, migration/rollback plan, smoke checks and documented outcome. Never equate merge with deploy.
- Release blockers: unauthorized access, loss/corruption of data, known duplicate canonical matches, fabricated results, failing required contracts/tests, unusable primary mobile flows, unverified recovery. No exceptions by agent inference.

## MAD-01.6 — Proposed first vertical slice and approval gate

Select one user scenario for owner approval: an authorized member browses a short synthetic match list and opens a match detail showing teams, verified participation, membership at play time, score and verified/unknown/split outcome. A minimal Community identity and Match module support this end-to-end flow; not a full roster manager or analytics platform.

Scope: module-owned local persistence, synthetic fixtures, read contract, authorization boundary with isolated test principal, responsive list/detail, empty/loading/error/unknown states, testable canonical identity. No real login provider integration, live collector, legacy import, production D1, Discord, full dashboard or generalized platform in this slice. Real authentication remains a release prerequisite; test principal must never be enabled in deployed production.

Acceptance: fixtures for known win/loss/draw, split, unknown outcome and unknown statistics; filter/paginate without duplicate records; inspect both teams; repeat fixture ingestion without duplication; unauthorized request rejected; mobile/desktop and keyboard flow; contract, boundary, migration and negative tests pass. Evidence includes exact commit, CI and reproducible local demo. Physical schema, endpoint shapes and event semantics are decided in stage 02 after approval, not in this product document.

### Owner decision list (not yet approved)

1. Approve MVP scope and proposed first slice; confirm Discord deferred or explicitly change scope.
2. Confirm cooperative/split match inclusion, historical membership uncertainty and metric semantics.
3. Confirm access defaults, technical roles, identity provider choice subject to feasibility, retention/privacy and deletion policy.
4. Approve source investigation and migration policy; actual source authorization and dry-run/production permissions remain separate gates.
5. Approve visual direction, language and accessibility target.
6. Approve release policy and measurement-before-numeric-target approach; architecture acceptance remains separate.

Until approvals are recorded, all sections above remain proposals. Stage 02 implementation tasks, real collection, deployments and migrations are not authorized. No new task registry.

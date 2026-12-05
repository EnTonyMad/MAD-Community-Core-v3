# MAD 3.0 Product

Status: draft foundation; owner approval required before product features.

## Known

The project is the next generation of MAD Community Core. This repository is a technical prototype, not a complete community product. The owner selected TypeScript, Hono, Cloudflare Workers, D1, React, Vite, and Python as the preliminary stack.

## Not specified

Personas, feature scope, authorization model, data retention, privacy policy, moderation policy, service levels, localization, and migration/cutover policy are unknown. No feature requirements are inferred from the MAD 2.2 implementation.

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

### Decisions remaining

MAD-01.2 identity, roles, privacy, retention; MAD-01.3 sources, validation, migration and cutover; MAD-01.4 visual direction, localization and accessibility; MAD-01.5 moderation, service levels, compatibility and release policy; MAD-01.6 final product approval and first slice selection. Architecture acceptance remains separate. The proposed WBS is in PR #3 until merged.

MAD 2.2 is historical evidence only: no copied code, schemas or business rules without the constitution's review process. Product behavior requires a new approved specification. No paid infrastructure, production deployment or new engineering task is authorized by this document.

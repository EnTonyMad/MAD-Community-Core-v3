# Contributor instructions

- Read PRODUCT.md, CONSTITUTION.md, ARCHITECTURE.md, DATA_MODEL.md, and ROADMAP.md before changing architecture.
- Treat unresolved items as questions, not requirements. Do not implement product features without owner approval.
- Follow the P0 independence rules in CONSTITUTION.md: MAD 2.2 is historical evidence, never an architecture or business-logic template.
- Do not transfer whole historical modules, branches, database schemas, or architectural dependencies without separate owner approval.
- Specify business behavior from approved MAD 3.0 documents. Before considering an old algorithm, formalize its rules, formulas, constraints, and examples; independently review correctness, security, dependencies, and compatibility.
- For each approved reused component, record exact provenance, transfer rationale, and new MAD 3.0 tests. A passing legacy test suite is not sufficient proof.
- Validate and normalize any future legacy data before canonical storage. The prototype must not import legacy data.
- Update architecture checks when boundaries are added. Checks must cover alias, bare-package, dynamic, and relative imports where statically detectable.
- Resolve legacy behavior conflicts in favor of approved MAD 3.0 specifications.
- Keep module dependencies inward. Cross-module communication uses `@mad/contracts` and the event port.
- Add immutable module-owned migrations only. Never connect checks to production D1 or copy legacy data into this repository.
- Run `npm run check` and `npm test` before proposing changes. CI must not deploy.
- Record architectural decisions in `docs/adr/` and update linked specs in the same change.
- Legacy is read-only evidence. See `docs/INDEPENDENCE_REVIEW.md`; do not import old code, schemas, snapshots, archives, secrets, or user data.
- For role-specific standing instructions, read the applicable file under `docs/roles/` before editing that area.
- `docs/MINDMAP.md` is the single editable source for the project map. Show only evidence and status stated in approved project sources; do not add status by inference. The Pages HTML is generated from this Markdown and must not be edited by hand.
- The Pages workflow publishes only the generated Markmap HTML artifact. Keep deployment permissions minimal and never upload the repository or other documentation as the Pages artifact.

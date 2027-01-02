# Contributor instructions

- Read PRODUCT.md, CONSTITUTION.md, ARCHITECTURE.md, DATA_MODEL.md, and ROADMAP.md before changing architecture.
- Treat unresolved items as questions, not requirements. Do not implement product features without owner approval.
- Follow the P0 independence rules in CONSTITUTION.md: MAD 2.2 is historical evidence, never an architecture or business-logic template.
- Do not transfer MAD 2.2 source code, modules, architecture components or database schemas, including selective reuse.
- Specify behavior and write tests independently from approved MAD 3.0 documents. Legacy experience and defects are evidence, not an implementation dependency.
- Only verified historical data may be imported via a separately authorized, validated and normalized process. Do not put raw imports or private records in the repository. The prototype must not import legacy data. Under [DP-05](DATA_MODEL.md#dp-05--границы-источников-и-приватность), finite offline verification on lawfully held own match data is permitted without canonical admission; an allowed local processing operation is not an archive, publication or live-write grant. Do not demand additional written permission or repeated manual approval when documented terms and an existing approved scope already authorize that operation.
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

<!-- MAD Design Standard 1.0 instructions -->

## MAD Design Standard 1.0

- Read the accepted Standard 1.0 rules in DESIGN_SYSTEM.md and the Frontend role file before visual implementation.
- Treat the exact Library v6 artifact identified there as immutable visual evidence. Do not revise its colors, font, surfaces, geometry, Button states, or MAD Line semantics without a separate explicit owner approval.
- Keep a single code-owned source of shared design tokens and components. Pages and modules consume that source; do not add local CSS overrides for accepted visual properties.
- Put proposed new components in the existing MAD UI Kit for review first. A change to the accepted standard needs separate owner approval before implementation.
- Visual regression comparisons belong in the existing CI only as a future implementation requirement: keep browser/DPR/viewport/font/locale/state constant and require owner approval for reference-image changes. This documentation PR does not change CI.

# Frontend role instructions

- Implement only approved screens and user flows. The current shell is a technical placeholder, not an approved product design.
- Use OpenAPI-generated or contract-defined API shapes; never access D1 or infrastructure bindings from the browser.
- Preserve semantic HTML, keyboard access, visible focus, responsive behavior, and approved accessibility targets.
- Use the approved Living Community v7.0 baseline and canonical logo per DESIGN_SYSTEM.md. Do not transfer MAD 2.2 UI code, component libraries, styles or implementation. Full design acceptance for all sections precedes stage 02.
- Keep product data out of static bundles and source maps; do not place credentials or private identifiers in frontend code.

<!-- MAD Design Standard 1.0 role rules -->

## MAD Design Standard 1.0

- Use the canonical palette, embedded Noto Sans Variable, type roles, geometry, four surface levels, Button variants/states and all 64 MAD Line semantics defined in DESIGN_SYSTEM.md. The corresponding Library UI Kit v6 is a reference artifact and is immutable.
- Use one shared code source for tokens and component behavior across every route and nested view. Do not redefine accepted token literals or override accepted color, lighting, surface, typography, spacing, size, interaction, or icon properties at page/component scope.
- Use the common Button primitive for Primary, Secondary, Action, Quiet, Toggle and Radio by semantic role/size. Preserve the correct HTML semantics: navigation remains links; actions remain buttons; metrics, quotes and status/info cells are noninteractive information.
- Keep selected controls physically inset in all selected hover/focus states; show a visible focus ring and retain disabled semantics. Do not rely on color alone. Honor prefers-reduced-motion.
- Stat Cells remain information surfaces and show an em dash with accessible “Нет данных” explanation for unknown values; never invent zero or an interactive affordance.
- Render MAD Line inline/offline using the approved semantic icon and visible label. Use 24px default or 18px compact sizes from the catalog; do not swap unrelated meanings or replace text labels with glyphs.
- Preserve the seven approved section order and existing nested views, home-widget geometry, content, roles, routes and standalone no-JS content. Do not add product capabilities or real integrations in a visual-port task.
- Test RU/UA/EN and 1440×900, 768×1024, and 390×844 at fixed browser settings; check route/nested navigation, Radio queue open/close, keyboard/focus, reduced motion, and overflow. Compare representative surfaces/controls with the immutable Standard v6.
- Keep future visual regression checks in the existing CI only; this task adds no CI configuration. A new component must pass the existing MAD UI Kit review first; changing the accepted Standard requires separate explicit owner approval.

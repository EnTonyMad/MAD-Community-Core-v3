# MAD 3.0 Design System

Status: technical UI shell only; visual direction awaits owner approval.

## Baseline

Use semantic HTML, keyboard operation, visible focus, responsive layout, and CSS custom properties. Do not copy the MAD 2.2 visual language or logo until asset rights, brand direction, and owner preference are confirmed. No product screens are specified.

## Tokens (provisional)

Neutral system colors, system font stack, 4px spacing scale, and standard control sizes may be used for the prototype only. Production color, typography, density, motion, iconography, contrast target, and component patterns require approval.


## MAD-01.4 — Proposed product visual direction

Status: owner review; no approved product screen or brand asset yet.

- Dark graphite background #17191C, surfaces #24272C, orange accent #F28B32, primary text #ECEEF0, secondary #A8ABB0. Semantic success #399E71, failure #CF5557, unknown #D1A552. These are candidate tokens, not verified contrast pairs. Use accessible text/icon/border variants as needed; never rely on color alone. Orange is accent, not all text.
- Original MAD identity; large readable typography, restrained depth, clear avatars and match imagery only from approved assets. No military/newspaper aesthetic, no copied 2.2 component or logo without review.
- Mobile-first primary navigation: MAD Today, Community, Matches, Analyzer; administration only for authorized roles. Desktop navigation may adapt; retain equivalent capabilities and deep links.
- First slice: match list and detail. Show date/map/score and outcome text, distinct team groups and available participant stats; unknown, split and missing values clearly labeled. Do not fabricate placeholder metrics. Loading, empty, error, stale and restricted states required. Paginate long lists.
- Use semantic HTML, visible keyboard focus, reduced-motion preference, responsive typography, minimum 44 CSS px preferred primary touch targets, no horizontal page overflow at 320 CSS px. Data tables may use accessible contained scrolling where necessary. Target WCAG 2.2 AA; verify contrast, keyboard operation and screen-reader labels before acceptance. Test 320/375/390/1440 CSS px; document browser/device limitations.
- Initial Russian UI proposed; string resources support future localization, locale-aware dates/numbers. Show freshness, coverage and provenance where useful without exposing restricted IDs.
- Acceptance: actual mobile and desktop screenshots, tested touch/keyboard navigation, readable score and statuses, no clipped content, meaningful loading/error/empty states, approved asset provenance. Wireframes and visual tokens require owner approval before implementation.

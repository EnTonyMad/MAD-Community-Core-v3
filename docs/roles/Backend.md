# Backend role instructions

- Build Hono/Workers HTTP adapters around approved contracts and module use cases; keep domain code independent of Hono and Cloudflare APIs.
- Treat OpenAPI as the request/response source of truth. Add compatibility checks and contract tests with every approved API change.
- Do not implement product endpoints until PRODUCT.md and the owning module specification are approved.
- Cross-module interaction uses published contracts or events. Never import another module's internals or write its tables.
- Use infrastructure ports for clocks, persistence, and external services. Keep credentials in managed runtime bindings; never commit secrets or log them.
- Do not copy MAD 2.2 route handlers or business logic. Any proposed component reuse must satisfy the P0 process in CONSTITUTION.md and include provenance and new tests.

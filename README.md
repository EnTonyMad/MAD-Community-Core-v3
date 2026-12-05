# MAD Community Core v3 foundation

Technical prototype only. Product requirements remain subject to owner approval. Start with [PRODUCT.md](PRODUCT.md), [CONSTITUTION.md](CONSTITUTION.md), and [ROADMAP.md](ROADMAP.md).

View the [interactive project map](https://entonymad.github.io/MAD-Community-Core-v3/), generated from [docs/MINDMAP.md](docs/MINDMAP.md).

## Local checks

Requires Node 22+, Python 3.12+, npm and SQLite (Python standard library). `npm ci`, `npm run check`, `npm test`, `python tools/check-migrations.py`, and `npx redocly lint openapi.yaml` validate isolated local artifacts. `npm run dev` starts the local Worker; Wrangler D1 local state is isolated under `.wrangler/`. No credentials are needed. Never connect this configuration to a production database.

CI validates only; it does not deploy. To build an inventory: `python tools/build_inventory.py > inventory.json`.

See [docs/INDEPENDENCE_REVIEW.md](docs/INDEPENDENCE_REVIEW.md) for the reuse boundary and review outcome.

# MAD Community Core v3 foundation

Technical prototype only. Product requirements remain subject to owner approval. Start with [PRODUCT.md](PRODUCT.md), [CONSTITUTION.md](CONSTITUTION.md), and [ROADMAP.md](ROADMAP.md).

View the [interactive project map](https://entonymad.github.io/MAD-Community-Core-v3/), generated from [docs/MINDMAP.md](docs/MINDMAP.md).

## Local checks

Requires Node 22+, Python 3.12+, npm and SQLite (Python standard library). `npm ci`, `npm run check`, `npm test`, `python tools/check-migrations.py`, and `npx redocly lint openapi.yaml` validate isolated local artifacts. `npm run dev` starts the local Worker; Wrangler D1 local state is isolated under `.wrangler/`. No credentials are needed. Never connect this configuration to a production database.

CI validates only; it does not deploy. To build an inventory: `python tools/build_inventory.py > inventory.json`.

See [docs/INDEPENDENCE_REVIEW.md](docs/INDEPENDENCE_REVIEW.md) for the reuse boundary and review outcome.

## Isolated integrated Worker

`wrangler.isolated.toml` is an optional local-only profile for the actual API entry point and Web Assets. It binds the local placeholder D1 only and maps `/` to the app's `index.html`; it does not change `wrangler.toml` or the guest-only `wrangler.preview.toml`. Build the web assets, apply migrations locally, then start it over HTTPS with explicit local-only Steam route configuration:

```sh
npm run build:web
npx wrangler d1 migrations apply mad-community-core-v3-local --config wrangler.isolated.toml --local --persist-to /tmp/mad-p01-d1 --force
npx wrangler dev --config wrangler.isolated.toml --local --persist-to /tmp/mad-p01-d1 --local-protocol https --ip 127.0.0.1 --port 8799 \
  --var MAD_ISOLATED_WEB_ENABLED:true \
  --var MAD_PUBLIC_ORIGIN:https://localhost:8799 \
  --var MAD_STEAM_START_PATH:/auth/steam/start \
  --var MAD_STEAM_CALLBACK_PATH:/auth/steam/callback \
  --var MAD_STEAM_SUCCESS_PATH:/ \
  --var MAD_SESSION_COOKIE_NAME:__Host-mad_session
```

These values are local test configuration, not credentials. Do not use `--remote`, do not initiate Steam login in this local smoke test, and do not deploy this profile. The configured origin must exactly match the HTTPS origin opened in the browser; without the explicit opt-in and route bindings, the Worker stays closed and does not serve the app shell.

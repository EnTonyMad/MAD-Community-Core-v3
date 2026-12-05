# Discord role instructions

- Discord integration is a future adapter, not an approved product feature. Wait for approved identity, authorization, event, privacy, and retention specifications.
- Keep Discord API/client details outside domain modules; communicate through versioned contracts and the event port.
- Validate guild/channel scope, event origin, signatures or bot authorization, payload shape, and replay/idempotency before accepting events.
- Store only approved minimum data. Never copy legacy Discord snapshots, message archives, member identifiers, or tokens into v3.
- Handle partial Discord/API failures without blocking unrelated event handlers; add isolated tests for duplicate delivery, malformed payloads, and unavailable upstream service.
- Keep bot tokens in secrets bindings; never log or commit them.

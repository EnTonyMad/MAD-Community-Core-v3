import http from 'node:http';
import { createSyntheticIdentityAdmin } from './synthetic.mjs';
import { createSyntheticIdentityAdminLocalHttpAdapter } from './local-http-adapter.mjs';

import { createStubIdentityTransport, createSyntheticSignIn } from './local-sign-in.mjs';

/** Actual loopback HTTP fixture. Explicit opt-in and fixed loopback binding are mandatory. */
export async function createIdentityAdminHttpFixture({ optIn = false, host = '127.0.0.1', now, stateStore, transport = createStubIdentityTransport() } = {}) {
  if (optIn !== true) throw new Error('identity admin HTTP fixture requires explicit opt-in');
  if (host !== '127.0.0.1') throw new Error('identity admin HTTP fixture only binds to loopback');
  const composition = createSyntheticIdentityAdmin({ stateStore });
  const worker = createSyntheticIdentityAdminLocalHttpAdapter(composition, { enabled: true, now, signIn: createSyntheticSignIn(transport) });
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      const address = server.address();
      const request = new Request(`http://127.0.0.1:${address.port}${incoming.url}`, {
        method: incoming.method,
        headers,
        ...(body.length > 0 ? { body } : {}),
      });
      const response = await worker.fetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      outgoing.end('{"error":"internal_error"}');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  return Object.freeze({
    baseUrl: `http://127.0.0.1:${address.port}`,
    composition,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  });
}

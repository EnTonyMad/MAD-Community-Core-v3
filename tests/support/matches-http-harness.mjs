import http from 'node:http';
import { Hono } from 'hono';
import { MatchReadApplication } from '../../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../../modules/matches/src/testing/in-memory-match-read-repository.ts';
import { createMatchReadHttpAdapter } from '../../apps/api/src/matches-read-adapter.ts';

const createRecord = (matchId, revision, outcome, { mapName = 'Synthetic Map A', completeness = 'incomplete' } = {}) => ({
  matchId, revision,
  playedAt: { status: 'confirmed', value: { instant: '2026-05-10T18:30:00Z', precision: 'minute' }, evidenceRef: 'evidence-private-date' },
  format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence-private-format' },
  map: mapName === null ? { status: 'unknown' } : { status: 'confirmed', value: mapName, evidenceRef: 'evidence-private-map' },
  outcome, completeness, statistics: 'unknown',
  teams: { status: 'confirmed', value: [{ teamId: 'team-private-mad', rosterSize: 5 }, { teamId: 'team-private-opponents', rosterSize: 5 }], evidenceRef: 'evidence-private-teams' },
  participants: [
    { personId: 'person-private-a', identityStatus: 'confirmed', teamId: 'team-private-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
    { personId: 'person-private-b', identityStatus: 'confirmed', teamId: 'team-private-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
  ],
  sourceAssociations: [{ sourceId: 'source-private', sourceRecordId: `record-${matchId}`, sourceRecordVersion: 'source-v9', payloadDigest: 'sha256:private-data' }],
  diagnostic: 'private-diagnostic',
});

export function createSyntheticMatchesHttpHarness({ scenario = 'access-tests' } = {}) {
  const accessState = {
    principal: 'member', active: true, revision: 'access-r1', fields: ['result', 'completeness', 'map', 'composition'],
    revokeAfter: null,
  };
  let records = scenario === 'archive'
    ? [
        createRecord('canonical-match-private-a', 'match-r1', 'win', { mapName: 'Synthetic Map A', completeness: 'complete' }),
        createRecord('canonical-match-private-b', 'match-r2', 'loss', { mapName: 'Synthetic Map B' }),
        createRecord('canonical-match-private-c', 'match-r3', 'draw', { mapName: null, completeness: 'complete' }),
        createRecord('canonical-match-private-d', 'match-r4', 'unknown', { mapName: 'Synthetic Map C' }),
        createRecord('canonical-match-private-e', 'match-r5', 'win', { mapName: null }),
      ]
    : [createRecord('canonical-match-private-a', 'match-r1', 'win'), createRecord('canonical-match-private-b', 'match-r2', 'unknown')];
  let viewRevision = 'synthetic-view-r1';
  const failNext = { list: false, card: false };
  const repository = new InMemoryMatchReadRepository(records, viewRevision);
  const repositoryPort = {
    async list(input) {
      if (failNext.list) { failNext.list = false; throw new Error('synthetic repository unavailable'); }
      const result = await repository.list(input);
      if (accessState.revokeAfter === 'list') revoke();
      return result;
    },
    async getById(matchId) {
      if (failNext.card) { failNext.card = false; throw new Error('synthetic repository unavailable'); }
      const result = await repository.getById(matchId);
      if (accessState.revokeAfter === 'card') revoke();
      return result;
    },
    referenceFor: matchId => repository.referenceFor(matchId),
    resolveReference: reference => repository.resolveReference(reference),
  };
  const revoke = () => {
    accessState.active = false;
    accessState.revision = `access-r${Number(accessState.revision.slice('access-r'.length)) + 1}`;
    accessState.revokeAfter = null;
  };
  const accessPort = {
    async authorizeList(context) {
      const allowed = accessState.active && context.principalId === 'test-member';
      return allowed
        ? { allowed: true, accessRevision: accessState.revision, fields: [...accessState.fields] }
        : { allowed: false, accessRevision: accessState.revision };
    },
    async authorizeCard(context) {
      const allowed = accessState.active && context.principalId === 'test-member';
      return allowed
        ? { allowed: true, accessRevision: accessState.revision, fields: [...accessState.fields] }
        : { allowed: false, accessRevision: accessState.revision };
    },
  };
  const reads = new MatchReadApplication(accessPort, repositoryPort);

  // Test principal is fixed by composition state; it never reads headers, query params, or bodies.
  const testPrincipalResolver = async () => accessState.principal === 'member'
    ? { principalId: 'test-member', sessionId: 'test-session-member' }
    : accessState.principal === 'guest'
      ? { principalId: 'test-guest', sessionId: 'test-session-guest' }
      : null;
  const worker = new Hono();
  worker.route('/api', createMatchReadHttpAdapter(reads, testPrincipalResolver));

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
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500, {
        'content-type': 'application/json',
        'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
        pragma: 'no-cache', expires: '0',
      });
      outgoing.end('{"error":"internal_error"}');
    }
  });

  return {
    accessState,
    repository,
    async fetch(request) { return worker.fetch(request); },
    get records() { return records; },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      return `http://127.0.0.1:${address.port}`;
    },
    async close() {
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
    setPrincipal(principal) { accessState.principal = principal; },
    setGrant({ active = accessState.active, fields = accessState.fields, revision = accessState.revision } = {}) {
      accessState.active = active;
      accessState.fields = [...fields];
      accessState.revision = revision;
    },
    revokeAfterRead(kind) { accessState.revokeAfter = kind; },
    failNextRead(kind) { failNext[kind] = true; },
    advanceView() {
      viewRevision = `synthetic-view-r${Number(viewRevision.slice('synthetic-view-r'.length)) + 1}`;
      records = records.map((record, index) => ({ ...record, revision: `match-r${Number(viewRevision.slice('synthetic-view-r'.length)) + index}` }));
      repository.replaceSnapshot(records, viewRevision);
    },
  };
}

export function requestHttp(baseUrl, path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ status: response.statusCode, headers: response.headers, body: json, raw });
      });
    });
    request.once('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

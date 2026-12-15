import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { resolveSteamSessionPrincipal } from '../apps/api/src/steam-openid-adapter.ts';
import { createCloudflareApiWorker, createD1MatchReadFeature } from '../apps/api/src/index.ts';
import { canonicalMatchRecencyKey } from '../modules/matches/src/application.ts';

const NOW = Date.parse('2026-12-15T10:00:00Z');
const SESSION_COOKIE = '__Host-mad_session';
const SESSION_TOKEN = 's'.repeat(43);

function matchRecord() {
  return {
    matchId: 'canonical-match-private-d1-test',
    revision: 'match-revision-r1',
    statisticalScope: 'eligible',
    playedAt: { status: 'confirmed', value: { instant: '2026-12-01T18:30:00Z', precision: 'date-time' }, evidenceRef: 'private-time-evidence' },
    matchDate: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00Z', evidenceRef: 'private-date-evidence' },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'private-format-evidence' },
    map: { status: 'confirmed', value: 'Synthetic Map', evidenceRef: 'private-map-evidence' },
    outcome: 'unknown',
    completeness: 'incomplete',
    statistics: 'unknown',
    teams: { status: 'unknown' },
    participants: [{ personId: 'canonical-person-private-d1-test', identityStatus: 'confirmed', teamId: 'team-private', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' }],
    sourceAssociations: [],
  };
}

async function applyMigration(database, source) {
  const statements = source.trim().split(/;(?=\s*(?:CREATE|INSERT)\b)/i).map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) await database.prepare(statement).run();
}

test('Cloudflare Worker composes an authorized D1 match read with the server session resolver and denies a revoked session', { timeout: 15000 }, async t => {
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'mad-api-worker-d1-'));
  let miniflare;
  t.after(async () => {
    await miniflare?.dispose();
    await rm(resourcePersistencePath, { recursive: true, force: true });
  });
  miniflare = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'mad-api-worker-d1-read-test',
      modules: true,
      script: 'export default { fetch() { return new Response("local-d1-test"); } };',
      d1Databases: { DB: 'mad-api-worker-d1-synthetic-id' },
    }],
    resourcePersistencePath,
  }));
  const database = await miniflare.getD1Database('DB');
  const foundationMigration = await readFile(new URL('../migrations/0001_foundation_event_receipts.sql', import.meta.url), 'utf8');
  const matchesMigration = await readFile(new URL('../migrations/0002_matches_d1_core.sql', import.meta.url), 'utf8');
  await applyMigration(database, foundationMigration);
  await applyMigration(database, matchesMigration);

  const record = matchRecord();
  await database.batch([
    database.prepare('INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref) VALUES(?, ?, NULL, ?, ?)')
      .bind(record.matchId, record.revision, JSON.stringify(record), 'private-revision-evidence'),
    database.prepare('INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)')
      .bind(record.matchId, record.revision, canonicalMatchRecencyKey(record), JSON.stringify(record)),
    database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)')
      .bind(record.matchId, record.participants[0].personId),
  ]);

  let active = true;
  const access = {
    async authorizeList(context) {
      assert.equal(context.principalId, 'server-resolved-person');
      return active
        ? { allowed: true, accessRevision: 'access-r1', fields: ['result', 'completeness', 'map', 'matchDate', 'matchFormat'] }
        : { allowed: false, accessRevision: 'access-r2' };
    },
    async authorizeCard(context, matchId) {
      assert.equal(context.principalId, 'server-resolved-person');
      assert.equal(matchId, record.matchId);
      return active
        ? { allowed: true, accessRevision: 'access-r1', fields: ['result', 'completeness', 'map', 'matchDate', 'matchFormat'] }
        : { allowed: false, accessRevision: 'access-r2' };
    },
  };
  const sessionAccess = {
    async resolveCurrentSession(token) {
      return active && token === SESSION_TOKEN
        ? { principalId: 'server-resolved-person', sessionId: 'server-session-r1', accessRevision: 'access-r1' }
        : null;
    },
  };
  const resolvePrincipal = request => resolveSteamSessionPrincipal(request, sessionAccess, SESSION_COOKIE, NOW);
  let compositionCalls = 0;
  const worker = createCloudflareApiWorker(bindings => {
    compositionCalls++;
    return { reads: { matches: createD1MatchReadFeature(bindings.DB, access, resolvePrincipal) } };
  });
  const bindings = { DB: database };
  const cookie = `${SESSION_COOKIE}=${SESSION_TOKEN}`;

  const ready = await worker.fetch(new Request('https://worker.invalid/ready'), bindings);
  assert.equal(ready.status, 200);
  assert.equal(compositionCalls, 1);

  const listResponse = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', {
    headers: { cookie, 'x-mad-role': 'Administrator', 'x-mad-principal': 'forged-client-principal' },
  }), bindings);
  assert.equal(listResponse.status, 200);
  assert.match(listResponse.headers.get('cache-control') ?? '', /no-store/);
  const list = await listResponse.json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].result, 'unknown');
  assert.equal(list.items[0].matchDate.instant, '2026-12-01T18:30:00.000Z');
  assert.equal(list.items[0].matchFormat, 'CS2');
  assert.doesNotMatch(JSON.stringify(list), /canonical-match-private-d1-test|canonical-person-private-d1-test|private-.*evidence/);

  const cardResponse = await worker.fetch(new Request(`https://worker.invalid/api/matches/${encodeURIComponent(list.items[0].cardRef)}`, { headers: { cookie } }), bindings);
  assert.equal(cardResponse.status, 200);
  assert.match(cardResponse.headers.get('cache-control') ?? '', /no-store/);
  assert.equal((await cardResponse.json()).result, 'unknown');

  active = false;
  const revoked = await worker.fetch(new Request('https://worker.invalid/api/matches?limit=1', { headers: { cookie } }), bindings);
  assert.equal(revoked.status, 403);
  assert.deepEqual(await revoked.json(), { error: 'restricted' });
  assert.match(revoked.headers.get('cache-control') ?? '', /no-store/);
});

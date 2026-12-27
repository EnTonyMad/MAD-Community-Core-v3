import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { matchOpenApi } from './support/openapi-response-assert.mjs';

const expectedCacheControl = 'private, no-store, no-cache, max-age=0, must-revalidate';
const adapters = [
  'community-chronicle-http-adapter.ts',
  'community-achievements-http-adapter.ts',
  'community-lobby-http-adapter.ts',
  'community-lobby-group-http-adapter.ts',
  'community-life-calendar-command-adapter.ts',
  'community-admin-http-adapter.ts',
  'community-media-http-adapter.ts',
  'community-assembly-http-adapter.ts',
  'community-charter-http-adapter.ts',
  'community-life-read-adapter.ts',
];

test('all Community API adapters enforce private no-store, cookie variation, and nosniff headers', async () => {
  for (const filename of adapters) {
    const source = await readFile(new URL(`../apps/api/src/${filename}`, import.meta.url), 'utf8');
    assert.ok(source.includes(expectedCacheControl), `${filename} must set the uniform private no-store policy`);
    assert.match(source, /(?:vary|Vary|['"]Vary['"]):\s*'authorization, cookie'/, `${filename} must vary on authorization and cookie`);
    assert.match(source, /['"]?(?:x-content-type-options|X-Content-Type-Options)['"]?:\s*'nosniff'/, `${filename} must set nosniff`);
  }
});

test('OpenAPI documents shipped match, admin, Charter, scope, and Lobby note contracts', () => {
  const { paths, components } = matchOpenApi;
  assert.ok(paths['/api/matches/coverage']?.get);
  assert.deepEqual(Object.keys(paths['/api/matches/coverage'].get.responses).sort(), ['200', '403', '405', '503']);
  assert.deepEqual(components.schemas.MatchArchiveCoverage.properties.quarantinedMatches.type, ['integer', 'null']);
  assert.match(paths['/api/matches/coverage'].get.description, /each card|per-card/i);

  const revoke = paths['/api/admin/technical-grants/site-administrator/revoke'].post;
  assert.deepEqual(revoke.parameters.map(parameter => parameter.name), ['Idempotency-Key']);
  assert.deepEqual(Object.keys(revoke.responses).sort(), ['200', '400', '403', '404', '409', '503']);
  assert.deepEqual(components.schemas.CommunityAdminRevokeSiteAdminRequest.required, ['memberRef', 'confirmCritical', 'reason']);

  const publish = paths['/api/community-life/charter/revisions'].post;
  assert.deepEqual(publish.parameters.map(parameter => parameter.name), ['Idempotency-Key']);
  assert.deepEqual(Object.keys(publish.responses).sort(), ['200', '201', '400', '401', '403', '405', '409', '503']);
  assert.ok(components.schemas.CommunityCharterPublishRequest.required.includes('confirmCritical'));
  assert.equal(components.schemas.CommunityCharterPublishRequest.properties.confirmCritical.const, true);
  assert.ok(components.schemas.CharterRevision.properties.publishedAt);
  assert.equal(components.schemas.CommunityCharterResponse.properties.canPublish.type, 'boolean');

  for (const path of ['/api/matches/summary', '/api/matches/profiles/{profileRef}', '/api/roster/profiles/{profileRef}']) {
    const scope = paths[path].get.parameters.find(parameter => parameter.name === 'scope');
    assert.deepEqual(scope.schema.enum, ['all', 'historical', 'strict']);
  }
  assert.equal(components.schemas.CommunityLobbyCreateInvitationRequest.properties.note.type[0], 'string');
  assert.ok(components.schemas.LobbyInvitation.properties.note);
});

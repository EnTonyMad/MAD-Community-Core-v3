import test from 'node:test';
import assert from 'node:assert/strict';
import { matchOpenApi } from './support/openapi-response-assert.mjs';

const { paths, components, info } = matchOpenApi;

test('Steam sign out contract revokes only the current same-origin session after durable confirmation', () => {
  const operation = paths['/auth/steam/logout'].post;
  assert.equal(operation.security.length, 0, 'the prototype does not publish a reusable client auth scheme');
  assert.match(operation['x-mad-access-boundary'], /never accepts a person or session identifier/i);
  assert.match(operation.description, /durably revoked/i);
  assert.deepEqual(Object.keys(operation.responses).sort(), ['204', '403', '405', '503']);
  assert.equal(operation.responses['204'].headers['Set-Cookie'].description, 'Expires only the configured current session cookie.');
});

test('match read contract documents its unversioned wire path and versioned schema', () => {
  assert.equal(info.version, '1.0.0');
  assert.match(info.description, /wire paths are unversioned/i);
  assert.match(info.description, /trusted server-side principal/i);
  const listParameters = paths['/api/matches'].get.parameters;
  assert.deepEqual(listParameters.map(parameter => parameter.name), ['limit', 'map', 'outcome', 'from', 'to', 'cursor']);
  assert.deepEqual([listParameters[0].required, listParameters[0].schema.minimum, listParameters[0].schema.maximum], [true, 1, 100]);
  assert.equal(listParameters[1].schema.maxLength, 80);
  assert.deepEqual(listParameters[2].schema.enum, ['all', 'win', 'draw', 'loss', 'unknown']);
  assert.equal(listParameters[3].schema.format, 'date');
  assert.equal(listParameters[4].schema.format, 'date');
  assert.equal(listParameters[5].schema.maxLength, 512);
  assert.deepEqual(Object.keys(paths['/api/matches'].get.responses).sort(), ['200', '400', '403', '405', '409', '500']);
  assert.deepEqual(Object.keys(paths['/api/matches/{matchRef}'].get.responses).sort(), ['200', '404', '405', '500']);
  assert.deepEqual(Object.keys(paths['/api/matches/profiles/{profileRef}'].get.responses).sort(), ['200', '400', '404', '405', '500']);
  assert.deepEqual(paths['/api/matches/profiles/{profileRef}'].get.parameters.map(parameter => parameter.name), ['profileRef', 'period', 'from', 'to', 'scope']);
  assert.equal(paths['/api/matches/{matchRef}'].get.responses['404'].$ref, '#/components/responses/NotFound');
  assert.match(components.responses.NotFound.description, /absent, hidden, or access was denied or revoked/i);
});

test('archive summary contract separates eligible scope from unknown outcomes and keeps unsupported metrics unknown', () => {
  const operation = paths['/api/matches/summary'].get;
  assert.deepEqual(operation.parameters.map(parameter => parameter.name), ['period', 'from', 'to', 'scope']);
  assert.deepEqual(Object.keys(operation.responses).sort(), ['200', '400', '403', '405', '500']);
  const body = components.schemas.MatchArchiveSummary;
  assert.deepEqual(body.required, ['period', 'dateUncertainMatches', 'eligibleMatches', 'knownOutcomeMatches', 'unknownOutcomeMatches', 'confirmedOutcomes', 'winPercent', 'metrics', 'coverage']);
  assert.equal(body.additionalProperties, false);
  assert.deepEqual(body.properties.period.enum, ['all', 'current-month', 'current-year', 'custom']);
  assert.equal(body.properties.dateUncertainMatches.type, 'integer');
  assert.equal(body.properties.coverage.const, 'unknown');
  assert.deepEqual(Object.keys(body.properties.confirmedOutcomes.properties).sort(), ['draws', 'losses', 'wins']);
  assert.equal(body.properties.winPercent.type.includes('null'), true);
  assert.deepEqual(body.properties.metrics.required, ['kd', 'adr', 'headshotPercent', 'rating']);
  for (const metric of Object.values(body.properties.metrics.properties)) assert.equal(metric.const, 'unknown');
  assert.ok(body.properties.maximumKills, 'approved max-kills field is part of the archive summary');
  assert.ok(body.properties.chemistry, 'approved chemistry field is part of the archive summary');
  for (const unsupported of ['personId', 'profileRef', 'accessRevision', 'matchId', 'hiddenMatches', 'coverageCount']) {
    assert.equal(JSON.stringify(body).includes(unsupported), false);
  }
  assert.equal(operation.responses['200'].headers['Cache-Control'].$ref, '#/components/headers/CacheControlNoStore');
});

test('only approved optional projection fields and explicit unknown states are in the wire schema', () => {
  const projection = components.schemas.MatchProjectionFields;
  assert.deepEqual(Object.keys(projection.properties).sort(), ['completeness', 'composition', 'concession', 'map', 'matchDate', 'matchFormat', 'participants', 'result', 'score', 'teams']);
  assert.equal(projection.required, undefined);
  assert.deepEqual(components.schemas.MatchResult.enum, ['win', 'draw', 'loss', 'unknown']);
  assert.deepEqual(components.schemas.MatchCompleteness.enum, ['complete', 'incomplete']);

  const map = components.schemas.MatchMap.oneOf;
  assert.equal(map.length, 2);
  assert.deepEqual(map[0].required, ['status', 'name']);
  assert.deepEqual(map[1].required, ['status']);
  assert.equal(map[1].properties.status.const, 'unknown');

  const composition = components.schemas.MatchComposition.oneOf;
  assert.deepEqual(composition[0].properties.sides.minItems, 2);
  assert.deepEqual(composition[0].properties.sides.maxItems, 2);
  assert.deepEqual(composition[1].properties.status.const, 'unknown');
  assert.deepEqual(components.schemas.MatchSideComposition.properties.participantCount.minimum, 0);

  for (const name of ['MatchProjectionFields', 'MatchListItem', 'MatchListResponse', 'MatchCardResponse']) {
    const serialized = JSON.stringify(components.schemas[name]);
    for (const unsupported of ['playedAt', 'personId', 'teamId', 'steamId', 'evidenceRef', 'sourceRecordId', 'payloadDigest', 'identityEvidenceRef', 'method']) assert.equal(serialized.includes(unsupported), false, `${name} must not disclose ${unsupported}`);
  }
});

test('successful match responses and error responses declare no-store headers', () => {
  for (const response of [paths['/api/matches'].get.responses['200'], paths['/api/matches/summary'].get.responses['200'], paths['/api/matches/{matchRef}'].get.responses['200'], paths['/api/matches/profiles/{profileRef}'].get.responses['200']]) {
    assert.deepEqual(Object.keys(response.headers).sort(), ['Cache-Control', 'Expires', 'Pragma', 'Vary']);
    assert.equal(response.headers['Cache-Control'].$ref, '#/components/headers/CacheControlNoStore');
  }
  for (const name of ['InvalidListRequest', 'Restricted', 'NotFound', 'MethodNotAllowed', 'StaleCursor', 'InternalError']) {
    assert.equal(components.responses[name].headers['Cache-Control'].$ref, '#/components/headers/CacheControlNoStore');
  }
});

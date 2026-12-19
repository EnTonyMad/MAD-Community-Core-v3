import test from 'node:test';
import assert from 'node:assert/strict';
import { matchOpenApi } from './support/openapi-response-assert.mjs';

const { paths, components } = matchOpenApi;

test('community-life read contract carries an optional owner revision in private no-store calendar records', () => {
  const operation = paths['/api/community-life/home'].get;
  assert.equal(operation.security.length, 0, 'the prototype does not define reusable client credentials');
  assert.deepEqual(Object.keys(operation.responses).sort(), ['200', '400', '403', '405', '500']);
  assert.equal(operation.responses['200'].headers['Cache-Control'].$ref, '#/components/headers/CacheControlNoStore');
  const item = components.schemas.CommunityLifeCalendarItem;
  assert.equal(item.properties.revision.pattern, '^synthetic-r[1-9][0-9]*$');
  assert.equal(item.required.includes('revision'), false, 'base sources without update support remain readable');
});

test('calendar update contract binds ownership, immutable audience, idempotency and optimistic revision', () => {
  const operation = paths['/api/community-life/calendar/events/{eventId}'].patch;
  assert.equal(operation.security.length, 0, 'caller identity comes from trusted server composition');
  assert.match(operation['x-mad-access-boundary'], /trusted current session/i);
  assert.match(operation.description, /Event ID and audience are immutable/i);
  assert.deepEqual(operation.parameters.map(parameter => [parameter.name, parameter.in, parameter.required]), [
    ['eventId', 'path', true],
    ['Idempotency-Key', 'header', true],
  ]);
  assert.deepEqual(Object.keys(operation.responses).sort(), ['200', '400', '401', '403', '409', '503']);
  const request = components.schemas.CommunityLifeCalendarUpdateRequest;
  assert.deepEqual(request.required, ['expected', 'title', 'description', 'time']);
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(request.properties.expected.required, ['revision', 'title', 'description', 'time']);
  assert.equal(request.properties.expected.properties.revision.pattern, '^synthetic-r[1-9][0-9]*$');
  assert.equal('audience' in request.properties, false, 'the caller cannot change or supply audience');
  assert.equal(operation.responses['200'].headers['Cache-Control'].$ref, '#/components/headers/CommunityLifeNoStore');
});

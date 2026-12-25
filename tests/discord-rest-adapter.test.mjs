import assert from 'node:assert/strict';
import test from 'node:test';
import { updateAssignedVoiceMessage } from '../modules/integrations/src/discord.ts';
import { createDiscordRestCompactVoiceMessagePort } from '../modules/integrations/src/discord-rest.ts';

const target = Object.freeze({
  guildId: '100000000000000001',
  channelId: '100000000000000002',
  messageId: '100000000000000003',
});

function response(status, value, headers = {}) {
  return new Response(value === undefined ? null : JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

test('IF-09 real adapter port updates only its configured target and reconciles a missing PATCH body', async () => {
  const calls = [];
  const current = new Set([target.channelId]);
  const expected = 'voice: 3';
  const port = createDiscordRestCompactVoiceMessagePort({
    target,
    botToken: async () => 'injected-test-secret',
    allowedChannels: async () => current,
    render: snapshot => snapshot.status === 'unavailable' ? 'voice activity unavailable' : `voice: ${snapshot.channels[0]?.active ?? 0}`,
    fetch: async (url, init) => {
      calls.push([url, init]);
      if (url.endsWith(`/channels/${target.channelId}`)) return response(200, { id: target.channelId, guild_id: target.guildId });
      if (init.method === 'PATCH') {
        return response(200, { id: target.messageId, channel_id: target.channelId });
      }
      if (init.method === 'GET') return response(200, { id: target.messageId, channel_id: target.channelId, content: expected });
      return response(500, { message: 'temporary' });
    },
  });

  assert.equal(await updateAssignedVoiceMessage({ current: async () => ({ status: 'current', channels: [{ channel: target.channelId, active: 3 }] }) }, port), 'updated');
  assert.deepEqual(calls.map(([, init]) => init.method), ['GET', 'PATCH', 'GET']);
  assert.equal(calls[0][0], `https://discord.com/api/v10/channels/${target.channelId}`);
  assert.equal(calls[1][0], `https://discord.com/api/v10/channels/${target.channelId}/messages/${target.messageId}`);
  assert.equal(calls[1][1].headers.Authorization, 'Bot injected-test-secret');
  assert.equal(JSON.parse(calls[1][1].body).content, expected);
  assert.deepEqual(JSON.parse(calls[1][1].body).allowed_mentions, { parse: [] });
  assert.equal(calls.some(([, init]) => init.method === 'POST'), false, 'the adapter never creates a message');

  current.clear();
  const callsBeforeDenial = calls.length;
  assert.equal(await updateAssignedVoiceMessage({ current: async () => ({ status: 'current', channels: [{ channel: target.channelId, active: 7 }] }) }, port), 'blocked');
  assert.equal(calls.length, callsBeforeDenial, 'revoked channel access prevents provider calls');
});

test('IF-09 adapter does not claim an unreconciled outcome and clears stale state through the assigned message', async () => {
  const requests = [];
  const port = createDiscordRestCompactVoiceMessagePort({
    target,
    botToken: async () => 'injected-test-secret',
    allowedChannels: async () => new Set([target.channelId]),
    render: snapshot => snapshot.status === 'unavailable' ? 'voice activity unavailable' : 'current',
    fetch: async (url, init) => {
      requests.push(init.method);
      if (url.endsWith(`/channels/${target.channelId}`)) return response(200, { id: target.channelId, guild_id: target.guildId });
      return init.method === 'PATCH'
        ? response(503, { message: 'provider unavailable' })
        : response(200, { id: target.messageId, channel_id: target.channelId, content: 'older protected state' });
    },
  });

  assert.equal(await updateAssignedVoiceMessage({ current: async () => { throw new Error('source unavailable'); } }, port), 'unknown');
  assert.deepEqual(requests, ['GET', 'PATCH', 'GET']);
});

test('IF-09 adapter reconciles a transport exception and refuses a channel outside the configured guild', async () => {
  const requests = [];
  let channelGuild = target.guildId;
  const port = createDiscordRestCompactVoiceMessagePort({
    target,
    botToken: async () => 'injected-test-secret',
    allowedChannels: async () => new Set([target.channelId]),
    render: () => 'current projection',
    fetch: async (url, init) => {
      requests.push([url, init.method]);
      if (url.endsWith(`/channels/${target.channelId}`)) return response(200, { id: target.channelId, guild_id: channelGuild });
      if (init.method === 'PATCH') throw new Error('synthetic connection reset after request');
      return response(200, { id: target.messageId, channel_id: target.channelId, content: 'current projection' });
    },
  });
  const voice = { current: async () => ({ status: 'current', channels: [] }) };

  assert.equal(await updateAssignedVoiceMessage(voice, port), 'updated');
  assert.deepEqual(requests.map(([, method]) => method), ['GET', 'PATCH', 'GET']);
  requests.length = 0;
  channelGuild = '100000000000000009';
  assert.equal(await updateAssignedVoiceMessage(voice, port), 'permanent');
  assert.deepEqual(requests.map(([, method]) => method), ['GET'], 'a guild mismatch blocks message mutation');
});

test('IF-09 adapter rechecks trusted channel access after the provider response', async () => {
  let permitted = true;
  const methods = [];
  const port = createDiscordRestCompactVoiceMessagePort({
    target,
    botToken: async () => 'injected-test-secret',
    allowedChannels: async () => permitted ? new Set([target.channelId]) : new Set(),
    render: () => 'current projection',
    fetch: async (url, init) => {
      methods.push(init.method);
      if (url.endsWith(`/channels/${target.channelId}`)) return response(200, { id: target.channelId, guild_id: target.guildId });
      permitted = false;
      return response(200, { id: target.messageId, channel_id: target.channelId, content: 'current projection' });
    },
  });
  const voice = { current: async () => ({ status: 'current', channels: [] }) };

  assert.equal(await updateAssignedVoiceMessage(voice, port), 'permanent');
  assert.deepEqual(methods, ['GET', 'PATCH']);
});

test('IF-09 adapter honors Retry-After before making another provider request', async () => {
  let time = 1000;
  let calls = 0;
  let patches = 0;
  const port = createDiscordRestCompactVoiceMessagePort({
    target,
    botToken: async () => 'injected-test-secret',
    allowedChannels: async () => new Set([target.channelId]),
    render: () => 'current',
    now: () => time,
    fetch: async (url) => {
      calls++;
      if (url.endsWith(`/channels/${target.channelId}`)) return response(200, { id: target.channelId, guild_id: target.guildId });
      patches++;
      return patches === 1
        ? response(429, { retry_after: 2 }, { 'Retry-After': '2' })
        : response(200, { id: target.messageId, channel_id: target.channelId, content: 'current' });
    },
  });
  const voice = { current: async () => ({ status: 'current', channels: [] }) };

  assert.equal(await updateAssignedVoiceMessage(voice, port), 'retryable');
  assert.equal(await updateAssignedVoiceMessage(voice, port), 'retryable');
  assert.equal(calls, 2, 'calls before the provider retry deadline are suppressed');
  time = 3000;
  assert.equal(await updateAssignedVoiceMessage(voice, port), 'updated');
  assert.equal(calls, 4);
});

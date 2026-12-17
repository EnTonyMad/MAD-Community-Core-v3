import assert from 'node:assert/strict';
import test from 'node:test';
import { createDiscordGatewayRuntime } from '../modules/integrations/src/discord-gateway-runtime.ts';
import { createGatewayVoicePort, createDiscordOnlineApplication } from '../modules/integrations/src/discord.ts';

const guild = '100000000000000001';
const open = '100000000000000002';
const closed = '100000000000000003';

function fakeConnection() {
  const listeners = new Set();
  return {
    source: {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    },
    send(event) { for (const listener of [...listeners]) listener(event); },
  };
}

function dispatch(connection, s, t, d) {
  connection.send({ type: 'dispatch', payload: { op: 0, s, t, d } });
}

function guildCreate(connection, s, id = guild) {
  dispatch(connection, s, 'GUILD_CREATE', {
    id,
    channels: [{ id: open, type: 2 }, { id: closed, type: 13 }, { id: '100000000000000004', type: 0 }],
    voice_states: [
      { user_id: 'private-user-1', channel_id: open },
      { user_id: 'private-user-2', channel_id: closed },
      { user_id: 'private-user-3', channel_id: '100000000000000004' },
    ],
  });
}

test('injected Gateway stream yields scoped current projection and fences gaps until a fresh snapshot', async () => {
  const connection = fakeConnection();
  const runtime = createDiscordGatewayRuntime(connection.source, { guildId: guild, allowlistedVoiceChannelIds: [open, closed] });
  const voice = createGatewayVoicePort(runtime);
  let audience = new Set([open]);
  const app = createDiscordOnlineApplication(voice, { async authorize() { return audience.size ? { status: 'authorized', channels: audience } : { status: 'denied' }; } });

  connection.send({ type: 'opened' });
  guildCreate(connection, 1, '100000000000000099');
  assert.deepEqual(await app.current({}), { status: 'unavailable' }, 'other guild cannot confirm this source');
  guildCreate(connection, 2);
  assert.deepEqual(await app.current({}), { status: 'current', channels: [{ channel: open, active: 1 }] }, 'trusted audience sees only its open channel');
  audience = new Set([closed]);
  assert.deepEqual(await app.current({}), { status: 'current', channels: [{ channel: closed, active: 1 }] }, 'closed-channel audience is independently scoped');
  audience = new Set([open]);

  dispatch(connection, 3, 'PRESENCE_UPDATE', { guild_id: guild, user: { id: 'must-not-escape' } });
  dispatch(connection, 4, 'VOICE_STATE_UPDATE', { guild_id: guild, user_id: 'private-user-4', channel_id: open });
  assert.deepEqual(await app.current({}), { status: 'current', channels: [{ channel: open, active: 2 }] }, 'filtered dispatch does not create a normalized sequence gap');

  dispatch(connection, 5, 'VOICE_STATE_UPDATE', { guild_id: guild, user_id: 'private-user-4', channel_id: closed });
  assert.deepEqual(await app.current({}), { status: 'current', channels: [{ channel: open, active: 1 }] });
  assert.equal(JSON.stringify(await app.current({})).includes('private-user'), false, 'ephemeral identities never enter the projection');

  dispatch(connection, 7, 'VOICE_STATE_UPDATE', { guild_id: guild, user_id: 'private-user-5', channel_id: open });
  assert.deepEqual(await app.current({}), { status: 'unavailable' }, 'upstream dispatch gap drops cached counts');
  dispatch(connection, 8, 'VOICE_STATE_UPDATE', { guild_id: guild, user_id: 'private-user-5', channel_id: open });
  assert.deepEqual(await app.current({}), { status: 'unavailable' }, 'events cannot restore a fenced source');

  connection.send({ type: 'opened' });
  assert.deepEqual(await app.current({}), { status: 'unavailable' }, 'new connection requires a confirmed snapshot');
  guildCreate(connection, 1);
  assert.deepEqual(await app.current({}), { status: 'current', channels: [{ channel: open, active: 1 }] }, 'confirmed snapshot restores current state');
  connection.send({ type: 'closed' });
  assert.deepEqual(await app.current({}), { status: 'unavailable' }, 'disconnect never serves stale state');
  voice.dispose();
  runtime.dispose();
});

test('unavailable guild and incomplete configured channel snapshot fail closed', async () => {
  const connection = fakeConnection();
  const runtime = createDiscordGatewayRuntime(connection.source, { guildId: guild, allowlistedVoiceChannelIds: [open, closed] });
  const voice = createGatewayVoicePort(runtime);
  connection.send({ type: 'opened' });
  dispatch(connection, 1, 'GUILD_CREATE', { id: guild, unavailable: true, channels: [], voice_states: [] });
  assert.deepEqual(await voice.current(), { status: 'unavailable' });
  connection.send({ type: 'opened' });
  dispatch(connection, 1, 'GUILD_CREATE', { id: guild, channels: [{ id: open, type: 2 }], voice_states: [] });
  assert.deepEqual(await voice.current(), { status: 'unavailable' }, 'a missing configured channel is not reported as empty');
  runtime.dispose();
  voice.dispose();
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { runCollector } from '../modules/integrations/src/collector.ts';
import { createDiscordOnlineApplication, createGatewayVoicePort, deliverDiscordEffect, readDiscordOnline, updateAssignedVoiceMessage } from '../modules/integrations/src/discord.ts';
import { EventDispatcher, MemoryEventReceiptStore } from '../packages/kernel/src/events.ts';

test('IF-09 filters current voice activity and never serves a disconnected snapshot', async () => {
  let snapshot = { status: 'current', channels: [
    { channel: 'synthetic-open', active: 2, unrelated: 'discard' },
    { channel: 'synthetic-closed', active: 1 },
  ] };
  let audience = new Set(['synthetic-open']);
  const read = () => readDiscordOnline({ current: async () => snapshot }, async () => audience);
  assert.deepEqual(await read(), { status: 'current', channels: [{ channel: 'synthetic-open', active: 2 }] });
  snapshot = { status: 'unavailable' };
  assert.deepEqual(await read(), { status: 'unavailable' });
  snapshot = { status: 'current', channels: [] };
  assert.deepEqual(await read(), { status: 'current', channels: [] });
  assert.deepEqual(await readDiscordOnline({
    current: async () => {
      audience = new Set();
      return { status: 'current', channels: [{ channel: 'synthetic-open', active: 2 }] };
    },
  }, async () => audience), { status: 'unavailable' });
});

test('IF-09 reusable application scopes a trusted context and fails closed on revocation or source failure', async () => {
  let permitted = true;
  let revokeDuringRead = false;
  let sourceReads = 0;
  let accessChecks = 0;
  const context = { principalId: 'synthetic-authorized-member', sessionId: 'synthetic-current-session' };
  const application = createDiscordOnlineApplication({
    async current() {
      sourceReads++;
      if (revokeDuringRead) permitted = false;
      return { status: 'current', channels: [
        { channel: 'synthetic-open', active: 2 },
        { channel: 'synthetic-private', active: 9 },
      ] };
    },
  }, {
    async authorize(received) {
      accessChecks++;
      assert.equal(received, context, 'the application receives only its trusted caller context');
      return permitted
        ? { status: 'authorized', channels: new Set(['synthetic-open']) }
        : { status: 'denied' };
    },
  });

  assert.deepEqual(await application.current(context), {
    status: 'current', channels: [{ channel: 'synthetic-open', active: 2 }],
  });
  assert.equal(accessChecks, 2, 'access is checked before and after the source read');

  permitted = false;
  assert.deepEqual(await application.current(context), { status: 'unavailable' });
  assert.equal(sourceReads, 1, 'denied access does not read the source');

  permitted = true;
  revokeDuringRead = true;
  assert.deepEqual(await application.current(context), { status: 'unavailable' });
  assert.equal(sourceReads, 2);

  const unavailable = createDiscordOnlineApplication({ current: async () => { throw new Error('synthetic source outage'); } }, {
    authorize: async () => ({ status: 'authorized', channels: new Set(['synthetic-open']) }),
  });
  assert.deepEqual(await unavailable.current(context), { status: 'unavailable' });
});

test('IF-09 Gateway seam accepts confirmed snapshots and ordered changes, then fails closed across gaps and reconnects', async () => {
  let listener;
  const gateway = {
    subscribe(next) {
      listener = next;
      return () => { listener = undefined; };
    },
  };
  const voice = createGatewayVoicePort(gateway);
  let allowed = new Set(['synthetic-open']);
  const application = createDiscordOnlineApplication(voice, {
    async authorize() {
      return allowed.size > 0 ? { status: 'authorized', channels: allowed } : { status: 'denied' };
    },
  });
  const emit = event => listener?.(event);

  assert.deepEqual(await application.current(undefined), { status: 'unavailable' }, 'no initial snapshot is never presented as current');
  emit({ type: 'connection-opened', generation: 1 });
  emit({ type: 'snapshot', generation: 1, sequence: 10, channels: [
    { channel: 'synthetic-open', active: 2 },
    { channel: 'synthetic-private', active: 9 },
  ] });
  assert.deepEqual(await application.current(undefined), {
    status: 'current', channels: [{ channel: 'synthetic-open', active: 2 }],
  });

  const change = { type: 'change', generation: 1, sequence: 11, channel: 'synthetic-open', active: 3 };
  emit(change);
  emit(change); // duplicate sequence does not duplicate or replay the change
  assert.deepEqual(await application.current(undefined), {
    status: 'current', channels: [{ channel: 'synthetic-open', active: 3 }],
  });

  emit({ type: 'change', generation: 1, sequence: 13, channel: 'synthetic-open', active: 7 });
  assert.deepEqual(await application.current(undefined), { status: 'unavailable' }, 'a sequence gap invalidates the cached projection');
  emit({ type: 'recovery-started', generation: 1 });
  emit({ type: 'snapshot', generation: 1, sequence: 14, channels: [{ channel: 'synthetic-open', active: 8 }] });
  assert.deepEqual(await application.current(undefined), { status: 'unavailable' }, 'same-generation recovery cannot confirm a snapshot');

  emit({ type: 'connection-opened', generation: 2 });
  emit({ type: 'snapshot', generation: 2, sequence: 1, channels: [
    { channel: 'synthetic-open', active: 4 },
    { channel: 'synthetic-private', active: 12 },
  ] });
  emit({ type: 'snapshot', generation: 1, sequence: 99, channels: [{ channel: 'synthetic-open', active: 99 }] });
  assert.deepEqual(await application.current(undefined), {
    status: 'current', channels: [{ channel: 'synthetic-open', active: 4 }],
  }, 'a stale prior-generation snapshot cannot overwrite the confirmed reconnect snapshot');

  emit({ type: 'snapshot', generation: 2, sequence: 2, channels: [
    { channel: 'synthetic-open', active: 4 }, { channel: 'synthetic-open', active: 5 },
  ] });
  assert.deepEqual(await application.current(undefined), { status: 'unavailable' }, 'malformed current-generation data clears the projection');
  emit({ type: 'snapshot', generation: 2, sequence: 3, channels: [
    { channel: 'synthetic-open', active: 4 }, { channel: 'synthetic-private', active: 12 },
  ] });

  allowed = new Set();
  assert.deepEqual(await application.current(undefined), { status: 'unavailable' }, 'current audience authorization remains required');
  allowed = new Set(['synthetic-private']);
  assert.deepEqual(await application.current(undefined), {
    status: 'current', channels: [{ channel: 'synthetic-private', active: 12 }],
  }, 'the same current snapshot is filtered against the newly authorized audience');
  emit({ type: 'disconnected', generation: 2 });
  assert.deepEqual(await application.current(undefined), { status: 'unavailable' });
  voice.dispose();
});

test('IF-09 edits one assigned compact message and blocks unavailable, unknown, and revoked updates', async () => {
  let target = { guildId: 'synthetic-guild', messageId: 'synthetic-assigned-message', channelId: 'voice-a' };
  let permitted = new Set(['voice-a']);
  let snapshot = { status: 'current', channels: [{ channel: 'voice-a', active: 1 }, { channel: 'voice-private', active: 9 }] };
  const edits = [];
  const outcomes = ['updated', 'updated', 'retryable', 'updated', 'unknown'];
  const voice = { current: async () => snapshot };
  const message = {
    assignedTarget: async () => target,
    allowedChannels: async () => permitted,
    editAssigned: async (id, value) => { edits.push([id, value]); return outcomes.shift() ?? 'updated'; },
  };
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'updated');
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'updated');
  assert.deepEqual(edits.map(([id]) => id), [target.messageId, target.messageId]);
  assert.ok(edits.every(([, value]) => value.channels.every(row => row.channel === 'voice-a')));
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'retryable');
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'updated');
  assert.equal(edits.length, 4);
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'unknown');
  assert.equal(edits.length, 5);

  permitted = new Set();
  const beforeRevocation = edits.length;
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'blocked');
  assert.equal(edits.length, beforeRevocation);
  permitted = new Set(['voice-a']);
  snapshot = { status: 'unavailable' };
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'updated');
  assert.equal(edits.length, beforeRevocation + 1);
  assert.deepEqual(edits.at(-1), [target.messageId, { status: 'unavailable' }]);
  snapshot = { status: 'current', channels: [{ channel: 'voice-a', active: 3 }] };
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'updated');
  assert.deepEqual(edits.at(-1), [target.messageId, { status: 'current', channels: [{ channel: 'voice-a', active: 3 }] }]);
  target = null;
  snapshot = { status: 'current', channels: [{ channel: 'voice-a', active: 1 }] };
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'blocked');
  assert.equal(edits.length, beforeRevocation + 2);

  target = { guildId: 'synthetic-guild', messageId: 'synthetic-assigned-message', channelId: 'voice-a' };
  permitted = new Set(['voice-a']);
  const reassigned = {
    ...message,
    assignedTarget: async () => target,
  };
  let assignments = 0;
  reassigned.assignedTarget = async () => ++assignments === 1
    ? { guildId: 'synthetic-guild', messageId: 'synthetic-assigned-message', channelId: 'voice-a' }
    : { guildId: 'synthetic-guild', messageId: 'different-message', channelId: 'voice-a' };
  assert.equal(await updateAssignedVoiceMessage(voice, reassigned), 'blocked');
  assert.equal(edits.length, beforeRevocation + 2);

  permitted = new Set(['another-channel']);
  assert.equal(await updateAssignedVoiceMessage(voice, message), 'blocked');
  assert.equal(edits.length, beforeRevocation + 2);
});

test('IF-09 clears stale displayed activity on source failure, preserves empty current, and leaves uncertain writes untouched', async () => {
  const target = { guildId: 'synthetic-guild', messageId: 'shown-message', channelId: 'voice-a' };
  let permitted = new Set(['voice-a']);
  let state = { status: 'current', channels: [{ channel: 'voice-a', active: 7 }] };
  const displayed = { value: { status: 'current', channels: [{ channel: 'voice-a', active: 7 }] } };
  const edits = [];
  let writeResult = 'updated';
  const message = {
    assignedTarget: async () => target,
    allowedChannels: async () => permitted,
    editAssigned: async (id, snapshot) => {
      edits.push([id, snapshot]);
      if (writeResult instanceof Error) throw writeResult;
      if (writeResult === 'unknown') return 'unknown';
      displayed.value = snapshot;
      return 'updated';
    },
  };

  assert.equal(await updateAssignedVoiceMessage({ current: async () => state }, message), 'updated');
  assert.equal(displayed.value.channels[0].active, 7);
  state = new Error('synthetic source timeout');
  assert.equal(await updateAssignedVoiceMessage({ current: async () => { throw state; } }, message), 'updated');
  assert.deepEqual(displayed.value, { status: 'unavailable' });
  assert.deepEqual(edits.at(-1), [target.messageId, { status: 'unavailable' }]);

  state = { status: 'current', channels: [] };
  assert.equal(await updateAssignedVoiceMessage({ current: async () => state }, message), 'updated');
  assert.deepEqual(displayed.value, { status: 'current', channels: [] });

  state = new Error('synthetic source timeout');
  permitted = new Set();
  const countBeforeRevocation = edits.length;
  assert.equal(await updateAssignedVoiceMessage({ current: async () => { throw state; } }, message), 'blocked');
  assert.equal(edits.length, countBeforeRevocation);
  assert.deepEqual(displayed.value, { status: 'current', channels: [] });

  permitted = new Set(['voice-a']);
  writeResult = 'unknown';
  assert.equal(await updateAssignedVoiceMessage({ current: async () => { throw new Error('synthetic source timeout'); } }, message), 'unknown');
  assert.deepEqual(displayed.value, { status: 'current', channels: [] });
  const writesBeforeFailure = edits.length;
  writeResult = new Error('synthetic write failure');
  assert.equal(await updateAssignedVoiceMessage({ current: async () => { throw new Error('synthetic source timeout'); } }, message), 'unknown');
  assert.equal(edits.length, writesBeforeFailure + 1);
  assert.deepEqual(displayed.value, { status: 'current', channels: [] });
});

for (const flow of ['IF-03', 'IF-04', 'IF-05', 'IF-06']) {
  test(`${flow}: reconcile an ambiguous delivery without duplicating the external effect`, async () => {
    const effects = new Set();
    let unknown = false;
    let attempts = 0;
    const transport = {
      reconcile: async e => unknown ? 'unknown' : effects.has(e.id) ? 'confirmed' : 'absent',
      deliver: async e => {
        attempts++;
        effects.add(e.id);
        unknown = true;
        throw new Error('synthetic timeout after effect');
      },
    };
    const effect = { id: 'synthetic-operation', flow, target: 'synthetic-scope', revision: 'r1' };
    const dispatcher = new EventDispatcher(new MemoryEventReceiptStore());
    let peer = 0;
    dispatcher.register('demo.effect', 'discord', async () => {
      const result = await deliverDiscordEffect(effect, transport, async () => true);
      if (result !== 'confirmed') throw new Error(result);
    });
    dispatcher.register('demo.effect', 'independent', async () => { peer++; });
    const event = { id: 'synthetic-event', type: 'demo.effect' };
    assert.equal((await dispatcher.dispatch(event)).length, 1);
    assert.equal((await dispatcher.dispatch(event)).length, 1);
    assert.equal(attempts, 1);
    unknown = false;
    assert.deepEqual(await dispatcher.dispatch(event), []);
    assert.deepEqual(await dispatcher.dispatch(event), []);
    assert.equal(attempts, 1);
    assert.equal(peer, 1);
  });
}

test('Discord effect rechecks authorization after transport reconciliation', async () => {
  let permitted = true;
  assert.equal(await deliverDiscordEffect({ id: 'op', flow: 'IF-04', target: 'scope', revision: 'r1' }, {
    reconcile: async () => { permitted = false; return 'absent'; },
    deliver: async () => assert.fail('must not deliver'),
  }, async () => permitted), 'blocked');
});

test('Discord delivery classifies permanent failures and bounds retryable attempts', async () => {
  const effect = { id: 'bounded-op', flow: 'IF-04', target: 'synthetic-scope', revision: 'r2' };
  let permanentAttempts = 0;
  assert.equal(await deliverDiscordEffect(effect, {
    reconcile: async () => 'absent',
    deliver: async () => { permanentAttempts++; return 'permanent'; },
  }, async () => true), 'permanent');
  assert.equal(permanentAttempts, 1);

  let retryableAttempts = 0;
  assert.equal(await deliverDiscordEffect(effect, {
    reconcile: async () => 'absent',
    deliver: async () => { retryableAttempts++; return 'retryable'; },
  }, async () => true, 8), 'retryable');
  assert.equal(retryableAttempts, 3);
});

test('synthetic collector isolates source failure and retries unresolved input at the same cursor', async () => {
  const cursors = new Map();
  const receipts = new Map();
  const attempts = [];
  let offline = true;
  let unresolved = true;
  let allowB = true;
  const source = id => ({
    id,
    readAfter: async cursor => {
      if (id === 'synthetic-a' && offline) throw new Error('source outage');
      const rows = [{ cursor: '1', input: 'record-1' }, { cursor: '2', input: 'record-2' }];
      return rows.slice(cursor === null ? 0 : Number(cursor));
    },
  });
  const sources = [source('synthetic-a'), source('synthetic-b')];
  const ingestion = {
    allowed: async id => id !== 'synthetic-b' || allowB,
    checkpoint: async id => cursors.get(id) ?? null,
    submit: async (id, previous, next, input) => {
      assert.equal(previous, cursors.get(id) ?? null);
      const key = JSON.stringify([id, next, input]);
      attempts.push(key);
      if (id === 'synthetic-b' && next === '1' && unresolved) return 'unknown';
      assert.equal(receipts.has(key), false);
      receipts.set(key, input);
      cursors.set(id, next);
      return 'recorded';
    },
  };
  const statuses = async () => (await runCollector(sources, ingestion)).map(result => result.status);
  assert.deepEqual(await statuses(), ['pending', 'pending']);
  assert.equal(cursors.size, 0);
  assert.equal(attempts.length, 1);
  unresolved = false;
  assert.deepEqual(await statuses(), ['pending', 'complete']);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(cursors.get('synthetic-b'), '2');
  assert.equal(receipts.size, 2);
  offline = false;
  allowB = false;
  assert.deepEqual(await statuses(), ['complete', 'blocked']);
  assert.equal(receipts.size, 4);
  allowB = true;
  assert.deepEqual(await statuses(), ['complete', 'complete']);
  assert.equal(attempts.length, 5);
});

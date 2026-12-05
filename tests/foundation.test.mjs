import test from 'node:test';
import assert from 'node:assert/strict';
import { EventDispatcher, MemoryEventReceiptStore } from '../packages/kernel/src/events.ts';
import { ModuleRegistry } from '../packages/kernel/src/modules.ts';
import { alphaModule } from '../modules/alpha/src/index.ts';
import { betaModule } from '../modules/beta/src/index.ts';

test('new independent beta module registers without changing alpha internals', () => {
  const registry = new ModuleRegistry();
  registry.register(alphaModule);
  registry.register(betaModule);
  assert.deepEqual(registry.list(), ['alpha', 'beta']);
});

test('event delivery is per-handler idempotent and failures are isolated', async () => {
  const store = new MemoryEventReceiptStore();
  const dispatcher = new EventDispatcher(store);
  let successCount = 0, failureCount = 0;
  dispatcher.register('demo.added', 'alpha.handler', async () => { successCount++; });
  dispatcher.register('demo.added', 'beta.handler', async () => { failureCount++; throw new Error('isolated failure'); });
  dispatcher.register('demo.added', 'gamma.handler', async () => { successCount++; });
  const event = { id: 'isolated-test-event-1', type: 'demo.added' };
  const first = await dispatcher.dispatch(event);
  const second = await dispatcher.dispatch(event);
  assert.deepEqual(first.map(x => x.handlerId), ['beta.handler']);
  assert.deepEqual(second.map(x => x.handlerId), ['beta.handler']);
  assert.equal(successCount, 2);
  assert.equal(failureCount, 2);
});

test('duplicate module registration is rejected', () => {
  const registry = new ModuleRegistry();
  registry.register(alphaModule);
  assert.throws(() => registry.register(alphaModule), /Duplicate module/);
});

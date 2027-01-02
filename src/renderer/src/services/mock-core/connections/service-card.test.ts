import { afterEach, expect, it } from 'vitest';
import type { ServiceAction } from '@koda/contracts/service-cards';
import { createMockCore, fixtureId, type MockCore } from '..';

const cores = new Set<MockCore>();
afterEach(() => {
  for (const core of cores) core.dispose();
  cores.clear();
});

const messageId = fixtureId('msg', 'dm-rune:rune-s2');
function fixture() {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  cores.add(core);
  core.sim.sessions.log(fixtureId('cnv', 'dm-rune'));
  const act = (action: ServiceAction, more: { ref?: string; text?: string; block?: number } = {}) =>
    core.client.integrations.act({ messageId, block: 1, ref: '18f3a1c2', action, ...more });
  const mail = () => {
    const block = core.sim.sessions.find(messageId).stored.message.blocks[1];
    return block?.type === 'service' ? block.items[0] : undefined;
  };
  return { core, act, mail };
}

it('writes what the person did into the stored card, and tells every window', async () => {
  const { core, act, mail } = fixture();
  const before = core.kernel.head;
  expect(mail()).toMatchObject({ unread: true });
  const { value, changeSeq } = await act('reply', { text: 'On its way.' });
  expect(value).toEqual({ ok: true });
  expect(changeSeq).toBeGreaterThan(before);
  expect(mail()).toMatchObject({
    done: { action: 'reply' },
    actions: ['reply', 'archive', 'delete'],
  });
  expect(mail()).not.toHaveProperty('unread');
});

it('offers what is done once no more', async () => {
  const { act, mail } = fixture();
  await act('archive');
  expect(mail()).toMatchObject({ done: { action: 'archive' }, actions: ['reply', 'delete'] });
  await act('delete');
  expect(mail()).toMatchObject({ done: { action: 'delete' }, actions: [] });
  await expect(act('delete')).rejects.toMatchObject({ code: 'db.conflict' });
});

it('refuses what the card does not have', async () => {
  const { core, act, mail } = fixture();
  await expect(act('reply')).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  await expect(act('redeploy')).rejects.toMatchObject({ code: 'db.conflict' });
  await expect(act('archive', { ref: 'another' })).rejects.toMatchObject({ code: 'db.conflict' });
  await expect(act('archive', { block: 0 })).rejects.toMatchObject({ code: 'db.conflict' });
  await expect(
    core.client.integrations.act({
      messageId: fixtureId('msg', 'nowhere'),
      block: 1,
      ref: '18f3a1c2',
      action: 'archive',
    }),
  ).rejects.toMatchObject({ code: 'message.not_found' });
  expect(mail()).not.toHaveProperty('done');
});

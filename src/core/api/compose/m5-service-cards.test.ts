import { expect, it } from 'vitest';
import { turn } from './m4-fixture';
import { ask, done } from './m4-proposal-fixture';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { gitHub } from './m5-service-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L16 AC 45: what an agent reads at a service is a card, and the person acts on it', async () => {
  const x = await gitHub(desktop);
  expect(x.first?.card).toMatchObject({
    type: 'service',
    integrationId: 'github',
    accountId: x.accountId,
    outcome: 'found',
    items: [
      {
        kind: 'issue',
        ref: '1',
        title: 'Login fails',
        url: 'https://github.com/acme/app/issues/1',
        actions: ['comment'],
      },
      { ref: '2', title: 'Dark mode' },
    ],
  });

  // The agent has no permission to write, and the click of the person needs no approval.
  await expect(x.act('On it')).resolves.toMatchObject({ value: { ok: true } });
  expect(x.comments).toEqual([[1, { body: 'On it' }]]);
  expect(x.cards()[0]?.card.items[0]).toMatchObject({
    done: { action: 'comment', at: new Date(x.t.clock.now()).toISOString() },
    actions: ['comment'],
  });
  const { items } = await x.t.client.integrations.listActivity({
    integrationId: 'github',
    accountId: x.accountId,
  } as never);
  expect(items[0]).toMatchObject({ result: 'success' });

  // Words are needed, and only what the card offers can be done.
  await expect(x.act()).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  for (const wrong of [{ action: 'delete' }, { ref: '9' }])
    await expect(x.act('x', wrong)).rejects.toMatchObject({ code: 'db.conflict' });
  await expect(x.act('x', { block: 99 })).rejects.toMatchObject({ code: 'db.conflict' });
  expect(x.comments).toHaveLength(1);
});

it('L16 AC 46: a permission that is off gives no button', async () => {
  const x = await gitHub(desktop, { write: false });
  expect(x.first?.card.items[0]).not.toHaveProperty('actions');
  await expect(x.act('On it')).rejects.toMatchObject({ code: 'db.conflict' });
});

it('L16 AC 46: a permission turned off later, a refusal and the kill switch stop the click', async () => {
  const x = await gitHub(desktop);
  const { integrations, guardrails } = x.t.client;
  await integrations.setScopeEnabled({ id: 'github', scopeId: 'issues:write', enabled: false });
  await expect(x.act('On it')).rejects.toMatchObject({ code: 'tool.unavailable' });
  await integrations.setScopeEnabled({ id: 'github', scopeId: 'issues:write', enabled: true });

  // A failure at the vendor leaves the card as it was.
  x.state.status = 422;
  await expect(x.act('On it')).rejects.toBeDefined();
  expect(x.cards()[0]?.card).toEqual(x.first?.card);
  x.state.status = 201;
  await guardrails.engageKillSwitch({} as never);
  await expect(x.act('On it')).rejects.toMatchObject({ code: 'guardrail.killed' });
  expect(x.comments).toEqual([]);
});

it('L08 AC 47: the same service read twice in one answer is one card', async () => {
  const x = await gitHub(desktop);
  await ask(x.t, x.conversationId, [turn([x.call]), turn([x.call]), done], 'Again');
  const cards = x.cards();
  expect(cards).toHaveLength(2);
  expect(cards[1]?.card.items.map(({ ref }) => ref)).toEqual(['1', '2']);
});

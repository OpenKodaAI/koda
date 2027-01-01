import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createMockCore, fixtureId, type MockCore } from '..';

/** What only the demo data of the mock has. The rules both Cores share are in the contract suites. */

let core: MockCore;
let api: KodaClient;
beforeEach(() => {
  core = createMockCore({ params: new URLSearchParams('live=off') });
  api = core.client;
});
afterEach(() => core.dispose());

const aut = (n: number) => fixtureId('aut', `auto-${n}`);

describe('the demo automations', () => {
  it('lists eight rows with ten runs each, and an empty workspace none', async () => {
    const { items } = await api.automations.list({});
    expect(items).toHaveLength(8);
    expect(items.every((row) => row.runs.length === 10)).toBe(true);
    const paused = await api.automations.list({ tab: 'paused' });
    expect(paused.items).toMatchObject([{ id: aut(8), pausedReason: 'failures' }]);
    const empty = createMockCore({ params: new URLSearchParams('seed=empty') });
    expect(await empty.client.automations.list({})).toEqual({ items: [], nextCursor: null });
    expect(await empty.client.automations.overview({})).toEqual({
      active: 0,
      runsThisWeek: 0,
      missedWhileOff: false,
    });
    empty.dispose();
  });

  it('keeps the reason of a skipped run and no cost for it', async () => {
    const { items } = await api.automations.runs({ id: aut(7) });
    expect(items.find((run) => run.status === 'skipped')).toMatchObject({
      skipReason: 'unchanged',
      summary: '',
      billedUsd: null,
    });
  });

  it('polls a connected account and says so, until the account is gone', async () => {
    const pace = { active: 'poll', latencyKey: 'automations.latency.poll', pollSeconds: 60 };
    expect((await api.automations.get({ id: aut(2) })).eventDelivery).toMatchObject(pace);
    const head = core.kernel.head;
    const github = core.state.connections.catalogue.get('github');
    for (const account of github?.view.accounts ?? []) account.status = 'expired';
    core.kernel.change('integrations', 'github');
    expect((await api.automations.get({ id: aut(2) })).eventDelivery).toBeUndefined();
    const told = core.kernel.changesAfter(head).filter(({ topic }) => topic === 'automations');
    expect(told.map(({ entityId }) => entityId)).toContain(aut(2));
  });

  it('a routine that an agent wrote needs its text confirmed before strangers can start it', async () => {
    const id = [...core.state.automations.rows.values()].find(
      (row) => row.pausedReason === 'needs-confirmation',
    )?.id as `rtn_${string}`;
    await expect(api.automations.setEnabled({ id, enabled: true })).rejects.toMatchObject({
      code: 'automation.needs_confirmation',
    });
    const { value } = await api.routines.update({ id, patch: { confirmAuthor: true } });
    expect(value).toMatchObject({ enabled: true, author: 'user' });
    expect((await api.automations.get({ id })).webhook?.url).toContain('/hooks/');
  });

  it('a rule of an automation names its editor, stays with it and goes with it', async () => {
    const rule = {
      automationId: aut(1),
      effect: 'allow',
      matcher: { kind: 'host', host: 'example.com' },
      appliesUnattended: true,
    } as const;
    const made = await api.guardrails.createRule({ rule });
    expect(made.value).toMatchObject({ automationId: aut(1), source: 'automation_editor' });
    await expect(
      api.guardrails.updateRule({ ruleId: made.value.id, rule: { automationId: aut(2) } }),
    ).rejects.toMatchObject({ code: 'rule.invalid_matcher' });
    await api.automations.delete({ id: aut(1) });
    expect((await api.guardrails.rules({ automationId: aut(1) })).items).toEqual([]);
  });
});

describe('the demo workers', () => {
  const conversationId = fixtureId('cnv', 's-eu-promo');
  const states = async () =>
    (await api.workers.list({ conversationId })).items.map(({ name, state }) => [name, state]);

  it('stop, continue and cancel change the card of the worker', async () => {
    expect(await states()).toEqual([
      ['promo-tests', 'running'],
      ['tax-rules', 'finished'],
    ]);
    const [worker] = (await api.workers.list({ conversationId })).items;
    const workerId = worker?.workerId ?? '';
    await api.workers.stop({ workerId });
    expect((await states())[0]).toEqual(['promo-tests', 'stopped']);
    await expect(api.workers.stop({ workerId })).rejects.toMatchObject({
      code: 'worker.not_active',
    });
    await api.workers.continue({ workerId });
    await api.workers.cancel({ workerId });
    expect((await states())[0]).toEqual(['promo-tests', 'cancelled']);
    await expect(api.workers.cancel({ workerId })).rejects.toMatchObject({ code: 'worker.final' });
  });
});

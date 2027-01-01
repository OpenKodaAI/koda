import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import type { EventStart } from './external';
import { automationHarness, OWNER } from './testing';

const envelope = {
  source: 'test',
  event: 'thing.changed',
  occurredAt: '2026-03-02T00:00:00.000Z',
  accountId: 'acc_1',
  actor: { id: 'u1', name: 'Grace' },
  resource: { kind: 'issue', id: 'i1' },
  thread: 'i1',
  title: 'Tides are late',
  url: 'https://example.test/i1',
  fields: { assignee: 'Ada' },
  createdByKoda: false,
  raw: { id: 'i1' },
};

async function setup(trigger: Record<string, unknown> = {}, prompt = 'Handle {{event.title}}') {
  const h = automationHarness(migratedTestDb());
  onTestFinished(async () => {
    await h.down();
    h.close();
  });
  const agentId = h.addAgent();
  h.blobs.set('blb_1', JSON.stringify(envelope));
  const create = (on: Record<string, unknown> = {}) =>
    h.service.create(
      {
        name: 'Watch',
        agentId,
        prompt,
        trigger: { kind: 'event', source: 'test', event: 'thing.changed', ...trigger, ...on },
      } as Parameters<typeof h.service.create>[0],
      OWNER,
    );
  const { value } = await create();
  const fire = (patch: Partial<EventStart> = {}, id: string = value.id) =>
    h.db.write((tx) =>
      h.automations.external.fire(tx, id, {
        ref: 'ie:test:k1',
        key: 'k1',
        payloadBlob: 'blb_1',
        chainDepth: 0,
        ...patch,
      }),
    );
  return { h, id: value.id, fire, create };
}

it('L18 §5.7.3: one event starts an automation once, also after the run and a restart', async () => {
  const { h, id, fire } = await setup();
  expect(fire().status).toBe('queued');
  expect(fire().status).toBe('duplicate');
  await h.flush();
  await h.end();
  await h.restart();
  expect(fire().status).toBe('duplicate');
  expect(h.runs(id)).toMatchObject([
    { cause: 'event', status: 'success', trigger_ref: 'ie:test:k1' },
  ]);
  expect(h.starts).toHaveLength(1);
  // The run owns the payload as well, and once.
  expect(h.shares).toEqual([{ id: 'blb_1', runId: h.runs(id)[0]?.id }]);
});

it('L18 §5.7.4: the stored envelope fills the variables, the thread and the account', async () => {
  const { h, fire } = await setup(
    { payloadIsRequest: true },
    '{{event.title}} / {{event.url}} / {{event.author}} / {{event}}',
  );
  fire({ chainDepth: 2 });
  await h.flush();
  const [start] = h.starts;
  expect(start).toMatchObject({
    principal: 'system',
    instructionSource: 'external',
    threadId: 'acc_1:i1',
    chainDepth: 2,
  });
  expect(start?.text).toContain('>Tides are late<');
  expect(start?.text).toContain('>https://example.test/i1<');
  expect(start?.text).toContain('>Grace<');
  expect(start?.text).toContain('"createdByKoda": false');
});

it('L18 §5.7.3: a disabled or deleted automation starts nothing and records nothing', async () => {
  const { h, id, fire } = await setup();
  h.service.setEnabled({ id, enabled: false }, OWNER);
  expect(h.automations.external.triggers()).toEqual([]);
  expect(fire().status).toBe('refused');
  expect(fire({}, 'aut_gone').status).toBe('refused');
  h.db.write((tx) =>
    h.automations.external.skip(tx, id, { reason: 'loop', ref: 'x', from: 1, to: 1, count: 1 }),
  );
  expect(h.runs(id)).toEqual([]);
});

it('L18 §5.12: a skip of the intake is one row in the history', async () => {
  const { h, id } = await setup({ scope: { kind: 'team', ids: ['t1'] }, delivery: 'poll' });
  expect(h.automations.external.triggers()).toEqual([
    {
      automationId: id,
      source: 'test',
      accountId: null,
      event: 'thing.changed',
      scope: { kind: 'team', ids: ['t1'] },
      delivery: 'poll',
      filter: '',
    },
  ]);
  const skip = () =>
    h.db.write((tx) =>
      h.automations.external.skip(tx, id, {
        reason: 'loop',
        ref: 'ie:test:k2',
        from: 5,
        to: 5,
        count: 1,
      }),
    );
  skip();
  expect(h.runs(id)).toMatchObject([{ status: 'skipped', skip_reason: 'loop', cause: 'event' }]);
  expect(h.shares).toEqual([]);
});

it('L18 §5.6: a filter takes the names its event lists and refuses any other', async () => {
  const { create } = await setup();
  const { value } = await create({ filter: 'assignee:ada' });
  expect(value.trigger).toMatchObject({ filter: 'assignee:ada' });
  await expect(create({ filter: 'colour:red' })).rejects.toMatchObject({
    code: 'automation.invalid_filter',
  });
});

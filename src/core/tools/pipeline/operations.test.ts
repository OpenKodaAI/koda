import * as z from 'zod';
import { expect, it, vi } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { defineTool } from '../registry/spec';
import { executeOperation } from '../registry/operation';
import { toolHarness } from '../testing/harness';

it('L08 AC 3, 21: a second native owner binds its own availability, account, target and output', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const accountId = t.ids.next('acc');
  let visible = false;
  let target = 'review-a';
  const effects: string[] = [];
  const spec = defineTool({
    name: 'fixture_review',
    input: z.strictObject({}),
    group: 'forge',
    origin: 'native',
    description: 'Review a temporary item.',
    classes: ['write', 'network'],
    taints: true,
    timeout: { defaultMs: 60000, maxMs: 300000 },
    maxResultTokens: 8000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'run', labelKey: 'tool.label.ran', activityKey: 'tool.label.running' },
    available: () => visible,
    async operation() {
      return {
        accountId,
        binding: 'd'.repeat(64),
        target,
        declared: ['write', 'network'],
        facts: {},
        remoteEffect: true,
        async perform(ctx, check, retry) {
          check();
          expect(retry).toBe(false);
          effects.push(ctx.stepId);
          return { output: 'reviewed' };
        },
      };
    },
    execute: executeOperation,
  });
  const h = toolHarness(t, {
    specs: [spec],
    decide: () => ({ decision: 'ask', reasonCodes: ['mode_ask'] }),
  });
  const signal = new AbortController().signal;
  expect((await h.pipeline.run(h.call(spec.name, {}), signal)).errorCode).toBe('tool.unavailable');
  visible = true;
  const request = h.call(spec.name, {});
  const task = h.pipeline.run(request, signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  target = 'review-b';
  h.approvals.answer(h.approvals.raised[0]!.approvalId, 'allow-once');
  expect((await task).errorCode).toBe('code.hash_stale');
  expect(effects).toEqual([]);
  const fresh = h.call(spec.name, {});
  const accepted = h.pipeline.run(fresh, signal);
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(2));
  h.approvals.answer(h.approvals.raised[1]!.approvalId, 'allow-once');
  expect(await accepted).toMatchObject({
    status: 'done',
    modelResult: expect.stringContaining('reviewed'),
  });
  expect(effects).toEqual([fresh.stepId]);
  expect(h.row(fresh.stepId)).toMatchObject({
    unknown_class: 1,
    integration_account_id: accountId,
  });
});

it('L23 §5.5: a grant is read at each decision, and one that went stops the action', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const grant = { live: true };
  let beforeCheck = () => {};
  const effects: string[] = [];
  const spec = defineTool({
    name: 'fixture_click',
    input: z.strictObject({}),
    group: 'browser',
    origin: 'native',
    description: 'Click a temporary button.',
    classes: ['computer'],
    taints: false,
    timeout: { defaultMs: 60000, maxMs: 300000 },
    maxResultTokens: 8000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'run', labelKey: 'tool.label.ran', activityKey: 'tool.label.running' },
    available: () => true,
    operation: () =>
      Promise.resolve({
        binding: 'e'.repeat(64),
        target: 'Save',
        declared: ['computer'] as const,
        facts: {
          computer: () => ({
            askAlways: false,
            granted: grant.live,
            grantOffered: true,
            ownObservationOnly: true,
          }),
        },
        perform(ctx, check) {
          beforeCheck();
          check();
          effects.push(ctx.stepId);
          return Promise.resolve({ output: 'clicked' });
        },
      }),
    execute: executeOperation,
  });
  const h = toolHarness(t, {
    specs: [spec],
    decide: ({ facts }) =>
      facts?.computer?.().granted
        ? { decision: 'allow', reasonCodes: ['session_grant'] }
        : { decision: 'ask', reasonCodes: ['first_use'], sessionOffered: true },
  });
  const signal = new AbortController().signal;
  const run = () => {
    const call = h.call(spec.name, {});
    return { call, done: h.pipeline.run(call, signal) };
  };
  const first = run();
  expect((await first.done).status).toBe('done');
  expect(h.approvals.raised).toHaveLength(0);
  // It goes between the decision and the action.
  beforeCheck = () => (grant.live = false);
  expect(await run().done).toMatchObject({ errorCode: 'guardrail.denied' });
  expect(effects).toEqual([first.call.stepId]);
  // The next call asks, and an answer counts although there is no grant.
  const asked = run();
  await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
  expect(h.approvals.raised[0]).toMatchObject({ sessionOffered: true, alwaysOffered: false });
  // A grant that comes while the question waits does not make it another call.
  grant.live = true;
  h.approvals.answer(h.approvals.raised[0]!.approvalId, 'allow-once');
  expect((await asked.done).status).toBe('done');
  expect(effects).toEqual([first.call.stepId, asked.call.stepId]);
});

it('L09 §5.15: an address that comes up during the action is judged with the others', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const reached: string[] = [];
  const judged: (readonly string[] | undefined)[] = [];
  const spec = defineTool({
    name: 'fixture_download',
    input: z.strictObject({}),
    group: 'browser',
    origin: 'native',
    description: 'Follow a temporary link.',
    classes: ['write'],
    taints: false,
    timeout: { defaultMs: 60000, maxMs: 300000 },
    maxResultTokens: 8000,
    concurrency: 'serial',
    deferred: false,
    view: { kind: 'run', labelKey: 'tool.label.ran', activityKey: 'tool.label.running' },
    available: () => true,
    operation: () =>
      Promise.resolve({
        binding: 'f'.repeat(64),
        target: 'Report',
        declared: ['write'] as const,
        facts: { urls: ['https://a.test/'] },
        perform(_ctx, check) {
          for (const url of ['https://a.test/2', 'https://b.test/']) {
            check([url]);
            reached.push(url);
          }
          return Promise.resolve({ output: 'saved' });
        },
      }),
    execute: executeOperation,
  });
  const h = toolHarness(t, {
    specs: [spec],
    decide: ({ facts }) => {
      judged.push(facts?.urls);
      return facts?.urls?.includes('https://b.test/')
        ? { decision: 'ask', reasonCodes: ['tainted_new_url'] }
        : { decision: 'allow', reasonCodes: ['mode_allow'] };
    },
  });
  const done = await h.pipeline.run(h.call(spec.name, {}), new AbortController().signal);
  expect(done).toMatchObject({ errorCode: 'guardrail.denied' });
  expect(reached).toEqual(['https://a.test/2']);
  expect(judged.at(-1)).toEqual(['https://a.test/', 'https://b.test/']);
});

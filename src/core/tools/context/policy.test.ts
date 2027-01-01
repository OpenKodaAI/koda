import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { defineTool } from '../registry/spec';
import { toolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

it('L09 §5.8.1: an ask reaches only the proposal handler with the exact reasons', async () => {
  const s = testSpecs();
  const propose = vi.fn(async () => ({ output: { status: 'pending_approval' } }));
  const h = toolHarness(t, {
    specs: [
      defineTool({ ...s.write, name: 'remember', group: 'memory', persistence: 'memory', propose }),
    ],
    decide: () => ({ decision: 'ask', reasonCodes: ['rule_ask'] }),
  });
  const request = h.call('remember', { id: '1' });
  const controller = new AbortController();
  const result = h.pipeline.run(request, controller.signal);
  try {
    await vi.waitFor(() => expect(h.row(request.stepId)).toBeDefined());
    expect(h.approvals.raised).toEqual([]);
    expect(await result).toMatchObject({
      status: 'done',
      modelResult: expect.stringContaining('pending_approval'),
    });
    expect(propose).toHaveBeenCalledWith(
      request.args,
      expect.objectContaining({ stepId: request.stepId }),
      ['rule_ask'],
    );
    expect(s.spy.calls).toEqual([]);
  } finally {
    controller.abort();
    await result;
  }
});

it('L09 §5.2: pin and global requests reach the policy with validated facts, denial dispatches nothing', async () => {
  const s = testSpecs();
  const propose = vi.fn(async () => ({ output: { status: 'pending_approval' } }));
  const decide = vi.fn(() => ({ decision: 'deny' as const }));
  const h = toolHarness(t, {
    specs: [
      defineTool({
        ...s.write,
        name: 'remember',
        group: 'memory',
        persistence: 'memory',
        input: z.strictObject({ pin: z.boolean() }),
        propose,
      }),
      defineTool({
        ...s.write,
        name: 'create_skill',
        group: 'skills',
        persistence: 'skill',
        input: z.strictObject({ scope: z.literal('global') }),
        propose,
      }),
    ],
    decide,
  });
  for (const [name, args, reason, global] of [
    ['remember', { pin: true }, 'pin_request', false],
    ['create_skill', { scope: 'global' }, 'protected_record', true],
  ] as const) {
    const result = await h.pipeline.run(h.call(name, args), new AbortController().signal);
    expect(result.status).toBe('denied');
    expect(decide).toHaveBeenLastCalledWith(
      expect.objectContaining({
        facts: expect.objectContaining({ protectedRecord: { reason, global, external: false } }),
      }),
    );
  }
  expect(propose).not.toHaveBeenCalled();
  expect(s.spy.calls).toEqual([]);
});

it('rechecks visibility for a guessed name and removes it from suggestions', async () => {
  const s = testSpecs();
  const h = toolHarness(t, {
    specs: [
      defineTool({ ...s.echo, name: 'secret_read', available: (ctx) => ctx.runId === undefined }),
    ],
  });
  const output = await h.pipeline.run(
    h.call('secret_read', { text: 'outside' }),
    new AbortController().signal,
  );
  expect(output.errorCode).toBe('tool.unavailable');
  const typo = await h.pipeline.run(h.call('secret_reead', {}), new AbortController().signal);
  expect(typo.modelResult).not.toContain('secret_read');
  expect(s.spy.calls).toEqual([]);
});

it('L08 AC 27, L10 AC 15: a full output keeps the specific quota refusal on both persisted and returned results', async () => {
  const s = testSpecs();
  const h = toolHarness(t, {
    specs: [
      defineTool({ ...s.write, name: 'write_file', group: 'files' }),
      defineTool({ ...s.write, name: 'create_artifact', group: 'artifacts' }),
    ],
    decide: () => ({ decision: 'deny', reasonCodes: ['storage_full'] }),
  });
  for (const [tool, code] of [
    ['write_file', 'guardrail.storage_full'],
    ['create_artifact', 'storage.quota_exceeded'],
  ] as const) {
    const call = h.call(tool, { id: 'x' });
    const result = await h.pipeline.run(call, new AbortController().signal);
    expect(result).toMatchObject({
      status: 'denied',
      errorCode: code,
      modelResult: expect.stringContaining(code),
    });
    expect(h.row(call.stepId)).toMatchObject({
      decision: 'deny',
      decision_reason: 'storage_full',
      error_code: code,
    });
  }
  expect(s.spy.calls).toEqual([]);
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { MAX_PENDING_INPUTS, createAgentInputs, type AgentInputsService } from './agent-inputs';
import { DEFAULT_INPUT_EXPIRY } from './deps';
import { askUserTool, requestDecisionTool } from './input-tools';
import { registered } from './spec';
import {
  fakeCtx,
  recordingEvents,
  seedRun,
  seedToolCall,
  seededRunFacts,
  type RecordedEvent,
} from './testing';

let t: MigratedTestDb;
let inputs: AgentInputsService;
let events: RecordedEvent[];

beforeEach(() => {
  t = migratedTestDb();
  seedRun(t.db);
  const sink = recordingEvents();
  events = sink.events;
  inputs = createAgentInputs({
    db: t.db,
    feed: t.feed,
    clock: t.clock,
    ids: t.ids,
    events: sink,
    runs: seededRunFacts,
    expiry: DEFAULT_INPUT_EXPIRY,
  });
});
afterEach(() => t.close());

const decisionArgs = {
  title: 'Which branch?',
  options: [
    { id: 'main', label: 'main' },
    { id: 'dev', label: 'dev', recommended: true },
  ],
};
const formArgs = {
  title: 'Trip details',
  fields: [
    { id: 'city', kind: 'text', label: 'City', required: true },
    { id: 'nights', kind: 'number', label: 'Nights' },
    {
      id: 'seat',
      kind: 'select',
      label: 'Seat',
      options: [
        { value: 'aisle', label: 'Aisle' },
        { value: 'window', label: 'Window' },
      ],
    },
  ],
};

const flush = () => new Promise((resolve) => setImmediate(resolve));
const pendingId = (prefix: string) =>
  t.db.conn
    .prepare(`select id from agent_inputs where state = 'pending' and id like '${prefix}%'`)
    .pluck()
    .get() as string;

describe('ask_user and request_decision (L08 §5.9, §5.10)', () => {
  it('L08 AC 15: request_decision produces a decision block and the first of two concurrent answers wins', async () => {
    seedToolCall(t.db, 'stp_1', 1, 'request_decision', decisionArgs);
    const tool = requestDecisionTool({ db: t.db, inputs });
    const ctx = fakeCtx();
    const call = tool.execute(tool.input.parse(decisionArgs), ctx);
    await flush();
    const id = pendingId('dec_');
    expect(ctx.blocks).toEqual([
      {
        type: 'decision',
        id,
        expiresAt: new Date(t.clock.now() + DEFAULT_INPUT_EXPIRY.expiryMs(false)).toISOString(),
        title: 'Which branch?',
        options: decisionArgs.options,
      },
    ]);
    const answers = await Promise.allSettled([
      Promise.resolve().then(() =>
        inputs.answer({ requestId: id, optionId: 'dev' }, 'local-desktop'),
      ),
      Promise.resolve().then(() =>
        inputs.answer({ requestId: id, optionId: 'main' }, 'local-desktop'),
      ),
    ]);
    expect(answers[0]).toMatchObject({ status: 'fulfilled', value: { value: { ok: true } } });
    expect(answers[1]).toMatchObject({
      status: 'rejected',
      reason: { code: 'tool.input_already_answered' },
    });
    await expect(call).resolves.toEqual({
      output: { answered: true, option_id: 'dev' },
      untrusted: null,
    });
    expect(ctx.blocks[0]).toMatchObject({ type: 'decision', resolvedOptionId: 'dev' });
    expect(events.map((e) => e.type)).toEqual(['input.requested', 'input.answered']);
    expect(events[1]).toMatchObject({ principal: 'local-desktop', payload: { requestId: id } });
  });

  it('L08 AC 15: ask_user produces a form block and returns the checked values', async () => {
    seedToolCall(t.db, 'stp_1', 1, 'ask_user', formArgs);
    const tool = askUserTool({ db: t.db, inputs });
    const ctx = fakeCtx();
    const call = tool.execute(tool.input.parse(formArgs), ctx);
    await flush();
    const id = pendingId('frm_');
    expect(ctx.blocks[0]).toMatchObject({
      type: 'form',
      id,
      title: 'Trip details',
      submitLabel: '',
    });
    expect(() =>
      inputs.answer({ requestId: id, values: { city: 'Lisbon', seat: 'roof' } }, 'local-desktop'),
    ).toThrow(expect.objectContaining({ code: 'tool.input_invalid' }));
    expect(() => inputs.answer({ requestId: id, values: { nights: 2 } }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'tool.input_invalid' }),
    );
    expect(() => inputs.answer({ requestId: id, optionId: 'x' }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'tool.input_invalid' }),
    );
    inputs.answer({ requestId: id, values: { city: 'Lisbon', nights: 2 } }, 'local-desktop');
    await expect(call).resolves.toEqual({
      output: { answered: true, values: { city: 'Lisbon', nights: 2 } },
      untrusted: null,
    });
    expect(ctx.blocks[0]).toMatchObject({ type: 'form', submitted: true });
  });

  it("L08 AC 15: an unattended run's unanswered input expires after 30 minutes with reason 'expired'", async () => {
    seedToolCall(t.db, 'stp_1', 1, 'request_decision', decisionArgs);
    const tool = requestDecisionTool({ db: t.db, inputs });
    const call = tool.execute(tool.input.parse(decisionArgs), fakeCtx({ unattended: true }));
    await flush();
    const id = pendingId('dec_');
    t.clock.advance(30 * 60_000 - 1);
    await flush();
    expect(inputs.expireDue()).toBe(0);
    t.clock.advance(1);
    await expect(call).resolves.toEqual({
      output: { answered: false, reason: 'expired' },
      untrusted: null,
    });
    expect(events.map((e) => e.type)).toEqual(['input.requested', 'input.expired']);
    expect(() => inputs.answer({ requestId: id, optionId: 'dev' }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'tool.input_not_pending' }),
    );
  });

  it.each(['expired', 'cancelled'] as const)(
    'R5768: an input that is %s while the disk is full ends when it has room',
    async (reason) => {
      seedToolCall(t.db, 'stp_1', 1, 'request_decision', decisionArgs);
      const tool = requestDecisionTool({ db: t.db, inputs });
      const ctx = fakeCtx({ unattended: true });
      const call = tool.execute(tool.input.parse(decisionArgs), ctx);
      const settled = vi.fn();
      void call.then(settled);
      await flush();
      const room = fullDisk(t.db);
      if (reason === 'expired') t.clock.advance(30 * 60_000);
      else ctx.abort();
      t.clock.advance(5_000);
      await flush();
      expect(settled).not.toHaveBeenCalled();
      room();
      t.clock.advance(30_000);
      await expect(call).resolves.toMatchObject({ output: { answered: false, reason } });
      expect(t.clock.pendingTimers()).toBe(0);
    },
  );

  it('an attended input waits 24 hours', async () => {
    seedToolCall(t.db, 'stp_1', 1, 'request_decision', decisionArgs);
    const tool = requestDecisionTool({ db: t.db, inputs });
    let settled = false;
    const call = tool.execute(tool.input.parse(decisionArgs), fakeCtx()).then((r) => {
      settled = true;
      return r;
    });
    t.clock.advance(23 * 3_600_000);
    await flush();
    expect(settled).toBe(false);
    t.clock.advance(3_600_000);
    await expect(call).resolves.toMatchObject({ output: { reason: 'expired' } });
  });

  it('a new user message supersedes the pending inputs of the run', async () => {
    seedToolCall(t.db, 'stp_1', 1, 'request_decision', decisionArgs);
    const tool = requestDecisionTool({ db: t.db, inputs });
    const call = tool.execute(tool.input.parse(decisionArgs), fakeCtx());
    await flush();
    expect(t.db.write((tx) => inputs.cancelForRun('run_1', tx))).toBe(1);
    await expect(call).resolves.toMatchObject({
      output: { answered: false, reason: 'superseded' },
    });
  });

  it('a stopped call cancels its input', async () => {
    seedToolCall(t.db, 'stp_1', 1, 'request_decision', decisionArgs);
    const tool = requestDecisionTool({ db: t.db, inputs });
    const ctx = fakeCtx();
    const call = tool.execute(tool.input.parse(decisionArgs), ctx);
    await flush();
    ctx.abort();
    await expect(call).resolves.toMatchObject({ output: { reason: 'cancelled' } });
    expect(t.db.conn.prepare('select state from agent_inputs').pluck().get()).toBe('cancelled');
  });

  it('ask_user refuses a credential field and points to request_secret', async () => {
    const tool = askUserTool({ db: t.db, inputs });
    const args = { title: 'Login', fields: [{ id: 'api_key', kind: 'text', label: 'Key' }] };
    await expect(tool.execute(tool.input.parse(args), fakeCtx())).rejects.toMatchObject({
      code: 'tool.use_request_secret',
    });
    const byLabel = { title: 'Login', fields: [{ id: 'f', kind: 'text', label: 'Your password' }] };
    await expect(tool.execute(tool.input.parse(byLabel), fakeCtx())).rejects.toMatchObject({
      code: 'tool.use_request_secret',
    });
  });

  it(`refuses a fifth pending input (${MAX_PENDING_INPUTS} at most per run)`, async () => {
    const tool = requestDecisionTool({ db: t.db, inputs });
    for (let i = 1; i <= MAX_PENDING_INPUTS; i += 1) {
      seedToolCall(t.db, `stp_${i}`, i, 'request_decision', decisionArgs);
      void tool.execute(tool.input.parse(decisionArgs), fakeCtx({ stepId: `stp_${i}` }));
    }
    seedToolCall(t.db, 'stp_9', 9, 'request_decision', decisionArgs);
    await expect(
      tool.execute(tool.input.parse(decisionArgs), fakeCtx({ stepId: 'stp_9' })),
    ).rejects.toMatchObject({ code: 'tool.too_many_pending_inputs' });
  });

  it('answering an unknown request fails tool.input_not_pending', () => {
    expect(() =>
      inputs.answer(
        { requestId: 'dec_01J0000000000000000000000X', optionId: 'a' },
        'local-desktop',
      ),
    ).toThrow(expect.objectContaining({ code: 'tool.input_not_pending' }));
  });

  it('validates inputs: 2 to 6 unique options, select fields need options', () => {
    const decision = registered(requestDecisionTool({ db: t.db, inputs }));
    expect(decision.parse({ title: 'x', options: [{ id: 'a', label: 'A' }] }).success).toBe(false);
    expect(
      decision.parse({
        title: 'x',
        options: [
          { id: 'a', label: 'A' },
          { id: 'a', label: 'B' },
        ],
      }).success,
    ).toBe(false);
    const form = registered(askUserTool({ db: t.db, inputs }));
    expect(
      form.parse({ title: 'x', fields: [{ id: 'a', kind: 'select', label: 'A' }] }).success,
    ).toBe(false);
    expect(form.classes({})).toEqual([]);
    expect(form.spec.timeout).toBeNull();
  });
});

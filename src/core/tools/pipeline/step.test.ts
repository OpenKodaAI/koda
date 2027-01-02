import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import * as z from 'zod';
import { defineTool, type ToolResult } from '../registry/spec';
import { toolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function setup(options: Parameters<typeof toolHarness>[1] = {}) {
  const s = testSpecs();
  const h = toolHarness(t, {
    specs: [s.echo, s.write, s.sleeper, s.send, s.proc, s.slowFetch],
    ...options,
  });
  return { s, h };
}

describe('step ordering (L08 §5.3, core6#8)', () => {
  it('N16: a failed check in a parallel group rejects once and admits no later call', async () => {
    const { s, h } = setup({
      decide: () => {
        throw new Error('injected policy failure');
      },
    });
    const calls = ['first', 'second'].map((id) => h.call('sleeper', { id }));
    await expect(h.pipeline.runStep(calls, new AbortController().signal)).rejects.toThrow(
      'injected policy failure',
    );
    expect(s.spy.calls).toEqual([]);
  });

  it('L08 AC 20: at most 8 read-only calls of one step run concurrently', async () => {
    const { s, h } = setup();
    const ac = new AbortController();
    const calls = Array.from({ length: 10 }, (_, i) => h.call('sleeper', { id: String(i) }));
    const step = h.pipeline.runStep(calls, ac.signal);
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(8));
    // The ninth starts only when one of the eight ends.
    s.spy.release[0]?.();
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(9));
    ac.abort('stop');
    const outcomes = await step;
    expect(outcomes).toHaveLength(10);
  });

  it('L08 AC 20: writes run serially in emission order', async () => {
    const { s, h } = setup();
    const calls = ['a', 'b', 'c'].map((id) => h.call('note', { id }));
    const outcomes = await h.pipeline.runStep(calls, new AbortController().signal);
    expect(outcomes.map((o) => o.modelResult)).toEqual(['noted a', 'noted b', 'noted c']);
    expect(s.spy.calls).toEqual([
      { name: 'note', id: 'a' },
      { name: 'note', id: 'b' },
      { name: 'note', id: 'c' },
    ]);
  });

  it('L08 AC 20: a call awaiting approval holds the later write until it is answered', async () => {
    const { s, h } = setup({
      decide: (input) =>
        input.toolName === 'fake_proc' ? { decision: 'ask', reasonCodes: ['mode_ask'] } : {},
    });
    const del = h.call('fake_proc', { id: 'rm -rf build' });
    const write = h.call('note', { id: 'build/x' });
    const ac = new AbortController();
    const step = h.pipeline.runStep([del, write], ac.signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    expect(s.spy.calls).toEqual([]);
    expect(h.row(write.stepId)).toBeUndefined();
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(1));
    s.spy.release[0]?.();
    await step;
    expect(s.spy.calls).toEqual([
      { name: 'fake_proc', id: 'rm -rf build' },
      { name: 'note', id: 'build/x' },
    ]);
  });

  it('L08 AC 46: the 17th call of one step gets tool.too_many_calls and does not run', async () => {
    const { s, h } = setup();
    const calls = Array.from({ length: 17 }, (_, i) => h.call('note', { id: String(i) }));
    const outcomes = await h.pipeline.runStep(calls, new AbortController().signal);
    expect(outcomes.slice(0, 16).every((o) => o.status === 'done')).toBe(true);
    expect(outcomes[16]).toMatchObject({ status: 'failed', errorCode: 'tool.too_many_calls' });
    expect(s.spy.calls).toHaveLength(16);
    expect(h.row(calls[16]?.stepId ?? '')).toMatchObject({ error_code: 'tool.too_many_calls' });
  });
});

describe('unknown sets by cause (L08 §4.1, R52)', () => {
  it('L08 AC 28: a process-set call that times out ends cancelled with tool.terminated, output and notice', async () => {
    const { s, h } = setup();
    const call = h.call('fake_proc', { id: 'x' });
    const run = h.pipeline.run(call, new AbortController().signal);
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(1));
    t.clock.advance(30_000);
    const out = await run;
    expect(out).toMatchObject({ status: 'cancelled', errorCode: 'tool.terminated' });
    expect(out.modelResult).toContain('partial x');
    expect(out.modelResult).toContain('terminated by Koda after 30 s');
    expect(h.approvals.raised).toEqual([]);
  });

  it('L08 AC 28: a process-set call stopped by runs.stop ends cancelled with tool.terminated', async () => {
    const { s, h } = setup();
    const ac = new AbortController();
    const run = h.pipeline.run(h.call('fake_proc', { id: 'x' }), ac.signal);
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(1));
    ac.abort('stop');
    expect(await run).toMatchObject({ status: 'cancelled', errorCode: 'tool.terminated' });
    expect(h.approvals.raised).toEqual([]);
  });

  it('L08 AC 28: a send call that times out is unknown with one outcome_unknown approval', async () => {
    const { s, h } = setup();
    const call = h.call('fake_send', { id: 'pr' });
    const run = h.pipeline.run(call, new AbortController().signal);
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(1));
    t.clock.advance(30_000);
    expect(await run).toMatchObject({ status: 'unknown' });
    expect(h.approvals.raised.map((a) => a.kind)).toEqual(['outcome_unknown']);
    expect(h.row(call.stepId)).toMatchObject({ status: 'unknown', unknown_class: 1 });
  });

  it('L08 §5.6 R5859: a call that asks the person keeps its time limit for its own work', async () => {
    let waited = 0;
    const { s, h } = setup({ waitedMs: () => waited });
    const run = h.pipeline.run(h.call('slow_fetch', { id: 'u' }), new AbortController().signal);
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(1));
    const ended = vi.fn();
    void run.then(ended);
    waited = 600_000;
    t.clock.advance(600_000);
    t.clock.advance(29_999);
    await ticks();
    expect(ended).not.toHaveBeenCalled();
    t.clock.advance(1);
    expect(await run).toMatchObject({ status: 'failed', errorCode: 'tool.timeout' });
  });

  it('L08 AC 28: a network read that times out fails with tool.timeout', async () => {
    const { s, h } = setup();
    const run = h.pipeline.run(h.call('slow_fetch', { id: 'u' }), new AbortController().signal);
    await vi.waitFor(() => expect(s.spy.calls).toHaveLength(1));
    t.clock.advance(30_000);
    expect(await run).toMatchObject({ status: 'failed', errorCode: 'tool.timeout' });
    expect(h.approvals.raised).toEqual([]);
  });

  it('L08 AC 28: a process-set call running when the Core is killed is unknown at the next boot', () => {
    const { h } = setup({ faults: ['tool.afterStarted'] });
    const call = h.call('fake_proc', { id: 'x' });
    return h.pipeline.run(call, new AbortController().signal).catch(() => {
      const again = toolHarnessReboot(h);
      expect(again).toEqual([{ stepId: call.stepId, status: 'unknown' }]);
      expect(h.row(call.stepId)).toMatchObject({ status: 'unknown' });
    });
  });

  it('L08 AC 21: quitting during a send leaves it unknown; happened → done, skip → skipped', async () => {
    const { s, h } = setup();
    const quit = async (id: string) => {
      const ac = new AbortController();
      const call = h.call('fake_send', { id });
      const run = h.pipeline.run(call, ac.signal);
      await vi.waitFor(() => expect(s.spy.calls.length).toBeGreaterThan(0));
      ac.abort('quit');
      expect(await run).toMatchObject({ status: 'unknown' });
      s.spy.calls.length = 0;
      return call;
    };
    const a = await quit('a');
    const b = await quit('b');
    expect(h.pipeline.resolveUnknown(a.stepId, 'happened').status).toBe('done');
    expect(h.pipeline.resolveUnknown(b.stepId, 'skip').status).toBe('skipped');
    expect(h.row(a.stepId)).toMatchObject({
      status: 'done',
      resolution: 'happened',
      error_code: null,
    });
    // L06 §5.11: the row of the chat says why the step has no result (R5679).
    expect(h.row(b.stepId)).toMatchObject({
      status: 'skipped',
      resolution: 'skip',
      error_code: 'run.step_skipped',
    });
    expect(h.approvals.raised[0]?.options).toEqual(['happened', 'run_again', 'skip']);
  });

  it('L08 AC 21: a runtime-executed call offers no run_again', () => {
    const { h } = setup();
    const call = h.call('fake_send', { id: 'r' });
    t.db.write((tx) => {
      h.session.log.openToolStep(tx, call);
      tx.conn
        .prepare(
          `insert into tool_calls (step_id, run_id, session_id, agent_id, executor, tool_name,
             args_json, args_digest, classes, unknown_class, status, view_kind, requested_at)
           values (?, ?, ?, ?, 'runtime', 'fake_send', '{}', ?, '["send"]', 1, 'running', 'tool', 0)`,
        )
        .run(call.stepId, call.runId, call.sessionId, call.agentId, '0'.repeat(64));
    });
    t.db.write((tx) =>
      tx.conn
        .prepare(`update tool_calls set executor = 'runtime' where step_id = ?`)
        .run(call.stepId),
    );
    // A runtime call found running: its approval offers happened and skip only.
    h.pipeline.recoverInterrupted();
    expect(h.approvals.raised.at(-1)?.options).toEqual(['happened', 'skip']);
    expect(() => h.pipeline.resolveUnknown(call.stepId, 'run_again')).toThrow();
  });

  it('L08 AC 22: a call awaiting approval at restart stays awaiting and runs once after the answer', async () => {
    const { s, h } = setup({ decide: () => ({ decision: 'ask', reasonCodes: ['mode_ask'] }) });
    const call = h.call('note', { id: '1' });
    const first = new AbortController();
    const run = h.pipeline.run(call, first.signal);
    await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
    first.abort('quit');
    await run;
    // A quit while waiting does not end the call: the row stays awaiting_approval.
    expect(h.row(call.stepId)).toMatchObject({ status: 'awaiting_approval' });
    expect(h.pipeline.recoverInterrupted()).toEqual([]);
    const resumed = h.pipeline.run(call, new AbortController().signal);
    h.approvals.answer(h.approvals.raised[0]?.approvalId ?? '', 'allow-once');
    expect(await resumed).toMatchObject({ status: 'done' });
    expect(s.spy.calls).toEqual([{ name: 'note', id: '1' }]);
    expect(h.approvals.raised).toHaveLength(1);
  });
});

/** Lets pending promise chains reach their next timer. */
async function ticks(n = 20) {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

describe('an aborted call never overlaps its own retry (adv-m3 tools #10)', () => {
  it('run_again waits for the first execution; while it still runs the user is asked again', async () => {
    const started: string[] = [];
    let finishFirst: (() => void) | undefined;
    const stuck = defineTool({
      name: 'stuck_send',
      group: 'meta',
      origin: 'native',
      description: 'test tool',
      classes: ['network', 'send'],
      taints: false,
      timeout: { defaultMs: 30_000, maxMs: 120_000 },
      maxResultTokens: 1_000,
      deferred: false,
      available: () => true,
      input: z.object({ id: z.string() }).strict(),
      concurrency: 'serial',
      view: { kind: 'tool', labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
      // Ignores its abort signal: the effect is still in flight after the call ended.
      execute: (input) => {
        started.push(input.id);
        return new Promise<ToolResult>((resolve) => {
          finishFirst = () => resolve({ output: 'sent' });
        });
      },
    });
    const h = toolHarness(t, { specs: [stuck] });
    const call = h.call('stuck_send', { id: 'x' });
    const ac = new AbortController();
    const run = h.pipeline.run(call, ac.signal);
    await vi.waitFor(() => expect(started).toEqual(['x']));
    ac.abort('quit');
    await ticks();
    t.clock.advance(5_000); // the abort grace ends with the executor still running
    expect(await run).toMatchObject({ status: 'unknown' });
    expect(h.approvals.raised).toHaveLength(1);

    const again = h.pipeline.runAgain(call, new AbortController().signal);
    await ticks();
    t.clock.advance(30_000);
    // Not a log line (round 2 N7): the call stays unknown and the user is asked again.
    expect(await again).toMatchObject({ status: 'unknown' });
    expect(started).toEqual(['x']); // never a second execution beside the first
    expect(h.approvals.raised).toHaveLength(2); // asked again
    expect(h.approvals.raised[1]?.details.rows[0]?.value).toBe('run.invalid_transition');

    finishFirst?.();
    await new Promise((r) => setImmediate(r));
    const retry = h.pipeline.runAgain(call, new AbortController().signal);
    await vi.waitFor(() => expect(started).toEqual(['x', 'x']));
    finishFirst?.();
    expect(await retry).toMatchObject({ status: 'done' });
  });

  it('run_again never runs other arguments: it replays the recorded call', async () => {
    const { s, h } = setup();
    const ac = new AbortController();
    const call = h.call('fake_send', { id: 'a' });
    const run = h.pipeline.run(call, ac.signal);
    await vi.waitFor(() => expect(s.spy.calls.length).toBeGreaterThan(0));
    ac.abort('quit');
    expect(await run).toMatchObject({ status: 'unknown' });
    s.spy.calls.length = 0;
    s.spy.release.length = 0;
    const again = h.pipeline.runAgain({ ...call, args: { id: 'b' } }, new AbortController().signal);
    await vi.waitFor(() => expect(s.spy.calls).toEqual([{ name: 'fake_send', id: 'a' }]));
    s.spy.release.forEach((r) => r());
    await again;
  });
});

describe('a hung executor is never overlapped by a later call on the same target (round 2 #10)', () => {
  function hungTool(started: string[], finish: Map<string, () => void>) {
    return defineTool({
      name: 'hung_write',
      group: 'meta',
      origin: 'native',
      description: 'test tool',
      classes: ['write'],
      taints: false,
      timeout: { defaultMs: 30_000, maxMs: 120_000 },
      maxResultTokens: 1_000,
      deferred: false,
      available: () => true,
      input: z.object({ id: z.string() }).strict(),
      concurrency: 'serial',
      view: {
        kind: 'tool',
        labelKey: 'tool.label.used',
        activityKey: 'tool.activity.using',
        target: (input) => input.id,
      },
      // Ignores its abort signal: still writing after the call ended.
      execute: (input) => {
        started.push(input.id);
        return new Promise<ToolResult>((resolve) => {
          finish.set(input.id, () => resolve({ output: 'ok' }));
        });
      },
    });
  }

  async function hangFirst(h: ReturnType<typeof toolHarness>, started: string[]) {
    const ac = new AbortController();
    const first = h.pipeline.run(h.call('hung_write', { id: 'out.md' }), ac.signal);
    await vi.waitFor(() => expect(started).toEqual(['out.md']));
    ac.abort('stop');
    await ticks();
    t.clock.advance(5_000); // the grace ends with the executor still running
    expect(await first).toMatchObject({ status: 'cancelled' });
  }

  it('the model retry (a new step id) waits until the hung executor settles', async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const h = toolHarness(t, { specs: [hungTool(started, finish)] });
    await hangFirst(h, started);
    const retry = h.pipeline.run(
      h.call('hung_write', { id: 'out.md' }),
      new AbortController().signal,
    );
    await ticks();
    expect(started).toEqual(['out.md']); // not started beside the hung one
    finish.get('out.md')?.();
    await vi.waitFor(() => expect(started).toEqual(['out.md', 'out.md']));
    finish.get('out.md')?.();
    expect(await retry).toMatchObject({ status: 'done' });
  });

  it('still running after the retry`s timeout: the retry fails tool.timeout and never runs', async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const h = toolHarness(t, { specs: [hungTool(started, finish)] });
    await hangFirst(h, started);
    const retry = h.pipeline.run(
      h.call('hung_write', { id: 'out.md' }),
      new AbortController().signal,
    );
    await ticks();
    t.clock.advance(30_000);
    const outcome = await retry;
    expect(outcome).toMatchObject({ status: 'failed', errorCode: 'tool.timeout' });
    expect(outcome.modelResult).toContain('still running');
    expect(started).toEqual(['out.md']);
  });

  it('a call on another target is not held', async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const h = toolHarness(t, { specs: [hungTool(started, finish)] });
    await hangFirst(h, started);
    const other = h.pipeline.run(
      h.call('hung_write', { id: 'other.md' }),
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(started).toEqual(['out.md', 'other.md']));
    finish.get('other.md')?.();
    expect(await other).toMatchObject({ status: 'done' });
  });
});

function toolHarnessReboot(h: ReturnType<typeof toolHarness>) {
  return h.pipeline.recoverInterrupted();
}

describe('bounded bookkeeping (adv-m3 tools #24)', () => {
  it('calls past the per-step limit get an answer each, but at most 48 failed rows', async () => {
    const { h } = setup();
    const calls = Array.from({ length: 200 }, (_, i) => h.call('note', { id: String(i) }));
    const outcomes = await h.pipeline.runStep(calls, new AbortController().signal);
    expect(outcomes).toHaveLength(200);
    expect(outcomes.slice(16).every((o) => o.errorCode === 'tool.too_many_calls')).toBe(true);
    const rows = t.db.conn
      .prepare("select count(*) from tool_calls where error_code = 'tool.too_many_calls'")
      .pluck()
      .get();
    expect(rows).toBe(48);
  });
});

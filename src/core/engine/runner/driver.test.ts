import { afterEach, describe, expect, it } from 'vitest';
import type { RuntimeTurn, NativeRuntime, NativeStepEvent } from '../../runtimes';
import type { AssembledTurn } from '../../context';
import type { ToolCallOutcome, ToolCallRequest } from '../../tools';
import { KodaError, seededRandom } from '../../kernel';
import { createRunRetry } from '../../provider-net';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { attendedRun } from '../queue/check-run';
import { sendIn } from '../queue/send';
import { createRunDriver } from './driver';
import type { LimitVerdict, RunnerPorts } from './ports';

/**
 * The run driver over S's real engine core (temp database, fake clock) with every other package
 * faked: a scripted native runtime, an assembler, a tool step, A's limits, budgets and approvals.
 */

type Turn =
  | {
      text?: string[];
      calls?: { name: string; args: unknown }[];
      usage?: boolean;
      /** The stop reason of `turn.completed` (default `end`). */
      stop?: 'end' | 'max-steps' | 'refusal' | 'error';
    }
  | { hold: true; text?: string[]; cutRow?: string }
  | {
      error: KodaError;
      partial?: string;
      failed?: { usageEventId: string | null; resetAt: number | null };
    };

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(cond: () => boolean, label = 'condition') {
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return;
    await tick();
  }
  throw new Error(`timed out waiting for ${label}`);
}

const useId = (n: number) => `use_${String(n).padStart(26, '0')}`;

function scriptedRuntime(turns: Turn[]) {
  const seen: RuntimeTurn[] = [];
  let n = 0;
  const flight = { now: 0, max: 0 };
  async function* step(input: RuntimeTurn): AsyncGenerator<NativeStepEvent> {
    flight.now += 1;
    flight.max = Math.max(flight.max, flight.now);
    try {
      yield* play(input);
    } finally {
      flight.now -= 1;
    }
  }
  async function* play(input: RuntimeTurn): AsyncGenerator<NativeStepEvent> {
    seen.push(input);
    const turn = turns[n] ?? { text: ['(no script)'] };
    n += 1;
    yield { type: 'turn.started', turnId: input.stepId, model: input.model.slug, effort: null };
    if ('error' in turn) {
      if (turn.partial) yield { type: 'text.delta', blockId: 'b', text: turn.partial };
      if (turn.failed) yield { type: 'call.failed', ...turn.failed };
      throw turn.error;
    }
    for (const text of turn.text ?? []) {
      yield { type: 'text.delta', blockId: 'b', text };
    }
    if ('hold' in turn) {
      await new Promise<void>((resolve) => {
        if (input.signal.aborted) resolve();
        input.signal.addEventListener('abort', () => resolve());
      });
      // provider-net's aborted row, linked from the cut step (adv-m3 renderer #17).
      if (turn.cutRow) yield { type: 'call.failed', usageEventId: turn.cutRow, resetAt: null };
      yield { type: 'turn.completed', turnId: input.stepId, stopReason: 'interrupted' };
      return;
    }
    for (const [i, call] of (turn.calls ?? []).entries()) {
      yield {
        type: 'tool.requested',
        callId: `call_${n}_${i}`,
        tool: call.name,
        input: call.args,
        riskClasses: [],
      };
    }
    yield {
      type: 'usage.recorded',
      usageEventId: turn.usage === false ? null : useId(n),
      usage: turn.usage === false ? null : { inputTokens: 10, outputTokens: 2 },
    };
    yield { type: 'turn.completed', turnId: input.stepId, stopReason: turn.stop ?? 'end' };
  }
  const runtime: NativeRuntime = {
    kind: 'native',
    capabilities: () => {
      throw new Error('unused');
    },
    step,
    turn: () => {
      throw new Error('unused');
    },
    interrupt: () => undefined,
    steer: () => 'injected',
    compact: () => 'unsupported',
    oneShot: () => Promise.reject(new Error('unused')),
    dispose: () => undefined,
  };
  return { runtime, seen, count: () => n, maxInFlight: () => flight.max };
}

function assembled(runId: string): AssembledTurn {
  return {
    turnContextBlobId: `blb_${'0'.repeat(64)}`,
    estimateTokens: 100,
    turnContext: {
      runId: runId as `run_${string}`,
      blobId: `blb_${'0'.repeat(64)}` as `blb_${string}`,
      sha256: '0'.repeat(64),
      tokens: 100,
      categories: {
        system: 100,
        memory: 0,
        knowledge: 0,
        skills: 0,
        instructions: 0,
        files: 0,
        tools: 0,
        integrations: 0,
        messages: 0,
        subagents: 0,
      },
    },
    fresh: false,
    request: { tools: [], messages: [], providerOptions: {}, breakpoints: 0, prefixHash: '' },
    categories: {},
    rawTokens: 100,
  };
}

interface ToolGate {
  calls: ToolCallRequest[];
  hold: boolean;
  release?: () => void;
  signals: AbortSignal[];
}

let h: EngineHarness | undefined;
let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  h?.close();
  h = undefined;
  close = undefined;
});

function setup(
  turns: Turn[],
  options: {
    step?: (runId: string) => LimitVerdict;
    /** A's verdict after each counted tool call (the consecutive-failure rule). */
    afterTool?: (ok: boolean) => LimitVerdict;
    budget?: () => 'ok' | 'ask' | 'hold';
    /** The output clamp A's budgets apply to an `ok` verdict (L09 AC 44). */
    clamp?: number;
    /** What a call does before A answers: it may wait for others (R5755). */
    admit?: (call: unknown, signal: AbortSignal) => Promise<void> | void;
    holdTools?: boolean;
    egress?: RunnerPorts['egress'];
    /** A's supersede answers `steerWaits` (an `outcome_unknown` approval is pending, row 16a). */
    steerWaits?: boolean;
    /** The agent facts throw (a failure before the driver's loop, adv-m3 engine #12). */
    agentsThrow?: boolean;
    /** A's `run_again` executions in flight for the run (adv-m3 r2 N3). */
    againSettled?: () => Promise<void>;
    routing?: NonNullable<RunnerPorts['routing']>;
  } = {},
) {
  const t = migratedTestDb();
  const harness = engineHarness(t);
  h = harness;
  const script = scriptedRuntime(turns);
  const raised: { kind: string; runId: string }[] = [];
  const superseded: string[] = [];
  const inputsCancelled: string[] = [];
  const reported: string[] = [];
  const closedSteps: string[] = [];
  const begun: Record<string, unknown>[] = [];
  const continued: string[] = [];
  const gate: ToolGate = { calls: [], hold: options.holdTools ?? false, signals: [] };
  let budgetAsked = false;
  /** Every call that A let through, and whether it still counts in the budgets. */
  const reservations: ('held' | 'given back')[] = [];
  const ports: RunnerPorts = {
    egress: options.egress,
    ...(options.routing ? { routing: options.routing } : {}),
    runtime: script.runtime,
    retryModel: createRunRetry({ clock: t.clock, random: seededRandom(42), maxRetries: () => 4 }),
    assembler: { assemble: (runId) => Promise.resolve(assembled(runId)) },
    tools: {
      async runStep(calls, signal) {
        gate.calls.push(...calls);
        gate.signals.push(signal);
        if (gate.hold) {
          await new Promise<void>((resolve) => {
            gate.release = resolve;
            signal.addEventListener('abort', () => resolve());
          });
        }
        return calls.map((): ToolCallOutcome => ({
          status: signal.aborted ? 'cancelled' : 'done',
          modelResult: 'ok',
          errorCode: null,
        }));
      },
    },
    limits: {
      begin: (runId, config) => void begun.push({ runId, ...config }),
      enterRunning: () => undefined,
      leaveRunning: () => undefined,
      step: (runId) => options.step?.(runId) ?? { kind: 'ok' },
      afterToolCall: (_runId, ok) => options.afterTool?.(ok) ?? { kind: 'ok' },
      continued: (_runId, limit) => void continued.push(limit),
      end: () => undefined,
    },
    budgets: {
      check: () => ({ kind: 'ok' }),
      async admit(call, signal) {
        await options.admit?.(call, signal);
        if (signal.aborted) return { kind: 'cut' };
        const verdict = options.budget?.() ?? 'ok';
        if (verdict === 'ask' && !budgetAsked) {
          budgetAsked = true;
          return { kind: 'ask', details: { rows: [], external: false, global: false } };
        }
        if (verdict === 'hold') return { kind: 'hold' };
        reservations.push('held');
        const at = reservations.length - 1;
        return {
          kind: 'ok',
          ...(options.clamp === undefined ? {} : { maxOutputTokens: options.clamp }),
          settle: () => void (reservations[at] = 'given back'),
        };
      },
    },
    approvals: {
      raise(input) {
        raised.push({ kind: input.kind, runId: input.runId });
        return { approvalId: `apr_${raised.length}` };
      },
      raiseEgress(input) {
        raised.push({ kind: 'egress', runId: input.runId });
        return { approvalId: `apr_${raised.length}` };
      },
      supersede(runId) {
        superseded.push(runId);
        return { superseded: [], steerWaits: options.steerWaits ?? false };
      },
      cancelInputs: (runId) => void inputsCancelled.push(runId),
    },
    agents: {
      forRun: () => {
        if (options.agentsThrow) throw new KodaError('agent.not_found');
        return { maxSteps: 60, maxRunMinutes: 30, maxOutputTokens: null };
      },
    },
    context: {
      reported: (input) => void reported.push(input.runId),
      closed: (stepId) => void closedSteps.push(stepId),
    },
    killSwitch: { isEngaged: () => false },
    commits: { onCommit: (listener) => t.bus.on('feed.appended', listener) },
    ...(options.againSettled
      ? { retries: { takeGrants: () => [], settled: options.againSettled } }
      : {}),
  };
  const driver = createRunDriver({
    ctx: harness.ctx,
    transitions: harness.core.transitions,
    writer: harness.core.writer,
    ports,
  });
  harness.core.attachDriver(driver);
  close = () => driver.close();
  const { agentId, conversationId } = harness.addAgent('Rune');
  const messages = (runId: string) =>
    harness.db.conn
      .prepare(
        "select id, status, text from messages where run_id = ? and author_kind = 'agent' order by ord",
      )
      .all(runId) as { id: string; status: string; text: string }[];
  /** `message.completed` statuses of the run's agent messages, in order (steered → complete). */
  const completions = (runId: string) =>
    (
      harness.db.conn
        .prepare(
          "select payload from session_events where run_id = ? and type = 'message.completed' order by seq",
        )
        .pluck()
        .all(runId) as string[]
    ).map((p) => (JSON.parse(p) as { status: string }).status);
  return {
    completions,
    reservations,
    ports,
    h: harness,
    driver,
    script,
    raised,
    superseded,
    inputsCancelled,
    reported,
    closedSteps,
    begun,
    continued,
    gate,
    agentId,
    conversationId,
    messages,
  };
}

describe('run driver (L06 §5 with L05 §5.2)', () => {
  it('L06 §5.13: refuses a stale checkout before dispatching a model step', async () => {
    const s = setup([{ text: ['should not run'] }]);
    const order: string[] = [];
    s.h.core.ctx.git = {
      begin() {
        order.push('begin');
        throw new KodaError('code.untrusted');
      },
      leave() {
        order.push('leave');
      },
      finish() {
        order.push('finish');
      },
      busy: () => false,
      settled: async () => {},
      network: () => undefined,
      drain: async () => {},
      holds: () => false,
      alone: async (_tree, task) => task(),
      restore: async () => {
        throw new Error('unexpected restore');
      },
      fork: async () => {
        throw new Error('unexpected fork');
      },
    };
    const sent = s.h.send(s.conversationId, 'hi');
    await s.driver.start(sent.runId);
    expect(s.script.count()).toBe(0);
    expect(s.h.run(sent.runId)).toMatchObject({ status: 'failed', error_code: 'code.untrusted' });
    expect(order).toEqual(['begin', 'finish', 'leave']);
  });
  it.each(['review', 'explain-failure'] as const)(
    'L20 §§5.9, 5.11: the queued %s purpose reaches the model',
    async (purpose) => {
      const s = setup([{ text: ['reviewed'] }]);
      const sent = s.h.db.write((tx) => {
        const queued = sendIn(
          s.h.ctx,
          s.h.core.transitions,
          tx,
          { conversationId: s.conversationId, text: 'reply', uploadIds: [], delivery: 'queue' },
          'local-desktop',
          'send',
        );
        tx.conn
          .prepare("update runs set permission_mode='plan',purpose=? where id=?")
          .run(purpose, queued.runId);
        return queued;
      });
      expect(s.h.status(sent.runId)).toBe('queued');
      s.h.core.scheduler.pass();
      await s.driver.start(sent.runId);
      expect(s.h.run(sent.runId)).toMatchObject({ status: 'completed' });
      expect(s.script.seen[0]?.purpose).toBe(purpose);
    },
  );
  it('L21 §5.1: the ledger row names the task and automation of the run', async () => {
    const s = setup([{ text: ['done'] }]);
    const { automationId, automationRunId } = s.h.automation();
    s.h.db.conn
      .prepare(
        `insert into automation_runs (id, automation_id, cause, status, created_at)
         values (?, ?, 'webhook', 'running', 0)`,
      )
      .run(automationRunId, automationId);
    const run = s.h.db.write((tx) =>
      s.h.core.work.start(tx, {
        ...attendedRun('automation', 'system'),
        purpose: 'automation',
        taskId: 'tsk_1',
        automationRunId,
        agentId: s.agentId,
        conversationId: s.conversationId,
        session: 'active',
        taint: [],
        message: { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: 'Go' }] },
        idempotencyKey: null,
      }),
    );
    if (run.status !== 'queued') throw new Error('no run');
    s.h.core.scheduler.pass();
    await s.driver.start(run.runId);
    expect(s.script.seen[0]).toMatchObject({
      purpose: 'automation',
      attribution: { runId: run.runId, taskId: 'tsk_1', automationId, automationRunId },
    });
  });
  it('drives a text reply to `completed`: one model step row, the ledger row on it', async () => {
    const s = setup([{ text: ['Hello ', 'there'] }]);
    const sent = s.h.send(s.conversationId, 'hi');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({ status: 'completed', error_code: null });
    expect(s.messages(sent.runId)).toEqual([
      expect.objectContaining({ status: 'complete', text: 'Hello there' }),
    ]);
    const steps = s.h.db.conn
      .prepare('select kind, status, usage_event_id from steps where run_id = ?')
      .all(sent.runId);
    expect(steps).toEqual([{ kind: 'model', status: 'done', usage_event_id: useId(1) }]);
    expect(s.reported).toEqual([sent.runId]);
    // adv-m3 renderer #32: the closed step's noted text is freed.
    expect(s.closedSteps).toEqual([s.script.seen[0]?.stepId]);
    expect(s.script.seen[0]?.purpose).toBe('chat');
    expect(s.script.seen[0]?.idempotencyKey).toMatch(new RegExp(`^${sent.runId}:stp_`));
  });

  it('L07 §5.10: only the triggering person can request a single remember before the first model step', async () => {
    const s = setup([{ text: ['done'] }, { text: ['ignored'] }]);
    const content = 'Report the sunset time.\nUse local time.';
    const first = s.h.send(s.conversationId, ' /remember  ' + content);
    await s.driver.start(first.runId);
    const second = s.h.send(s.conversationId, '/remember internal', 'system');
    await s.driver.start(second.runId);
    expect(s.gate.calls).toMatchObject([
      {
        toolName: 'remember',
        agentId: s.agentId,
        runId: first.runId,
        args: { content, kind: 'fact', scope: 'agent', pin: false },
      },
    ]);
    expect(s.script.count()).toBe(2);
  });

  it('runs the tool calls of a step through the pipeline, then the next step', async () => {
    const s = setup([{ calls: [{ name: 'read_file', args: { path: 'a' } }] }, { text: ['done'] }]);
    const sent = s.h.send(s.conversationId, 'read a');
    await s.driver.start(sent.runId);
    expect(s.gate.calls).toEqual([
      expect.objectContaining({ toolName: 'read_file', args: { path: 'a' }, runId: sent.runId }),
    ]);
    expect(s.script.count()).toBe(2);
    expect(s.h.status(sent.runId)).toBe('completed');
  });

  it('L06 AC 6: a steer during text streaming cuts the stream, completes the message `steered` and continues the same run in a new message', async () => {
    const s = setup([{ hold: true, text: ['partial'] }, { text: ['after steer'] }]);
    const sent = s.h.send(s.conversationId, 'write a story');
    const done = s.driver.start(sent.runId);
    await until(() => s.messages(sent.runId).length === 1 && s.script.count() === 1, 'stream');
    const steer = s.h.send(s.conversationId, 'make it short', 'local-desktop', {
      delivery: 'steer',
    });
    expect(steer.disposition).toBe('steered');
    expect(steer.runId).toBe(sent.runId);
    await done;
    const msgs = s.messages(sent.runId);
    expect(s.completions(sent.runId)).toEqual(['steered', 'complete']);
    expect(msgs[0]?.text).toBe('partial');
    expect(msgs[1]?.text).toBe('after steer');
    expect(s.h.status(sent.runId)).toBe('completed');
  });

  it('L06 AC 7: a steer while the run waits on an approval supersedes it (A), the run goes on', async () => {
    const s = setup([{ calls: [{ name: 'write_file', args: { path: 'a' } }] }, { text: ['ok'] }], {
      holdTools: true,
    });
    const sent = s.h.send(s.conversationId, 'write a');
    const done = s.driver.start(sent.runId);
    await until(() => s.gate.calls.length === 1, 'tool call');
    s.h.core.transitions.apply(sent.runId, 'approval_requested', 'system');
    expect(s.h.status(sent.runId)).toBe('waiting_approval');
    s.h.send(s.conversationId, 'never mind', 'local-desktop', { delivery: 'steer' });
    expect(s.superseded).toEqual([sent.runId]);
    s.gate.release?.();
    await done;
    expect(s.completions(sent.runId)).toEqual(['steered', 'complete']);
  });

  it('adv-m3 r2 N9: a parked drive cannot consume a network request', async () => {
    const accepted: string[] = [];
    const host = 'example.test';
    let blocked = false;
    const s = setup([{ calls: [{ name: 'shell', args: {} }] }, { text: ['end'] }], {
      holdTools: true,
      egress: {
        next: () => (blocked ? { host, hostClass: 'fetch-only', stepId: null } : undefined),
        asked: (_, value) => {
          accepted.push(value.host);
          blocked = false;
        },
        end: () => undefined,
      },
    });
    const { runId } = s.h.send(s.conversationId, 'check connection');
    const done = s.driver.start(runId);
    await until(() => s.gate.calls.length === 1, 'shell call');
    blocked = true;
    s.h.core.transitions.apply(runId, 'kill', 'system');
    s.gate.release?.();
    await done;
    expect(accepted).toEqual([]);
    s.h.core.commands.resume(runId, 'local-desktop');
    s.h.core.scheduler.pass();
    await until(() => s.h.status(runId) === 'waiting_approval', 'network approval');
    expect(accepted).toEqual([host]);
    s.h.core.transitions.apply(runId, 'answered', 'local-desktop');
    await until(() => s.h.status(runId) === 'completed', 'resumed run');
    expect(accepted).toEqual([host]);
  });

  it('L06 AC 8: pause during a tool step lets it finish, then the run is `paused`; resume puts it back at the head', async () => {
    const s = setup(
      [{ calls: [{ name: 'shell', args: { command: 'sleep 1' } }] }, { text: ['x'] }],
      {
        holdTools: true,
      },
    );
    const sent = s.h.send(s.conversationId, 'run it');
    const done = s.driver.start(sent.runId);
    await until(() => s.gate.calls.length === 1, 'tool call');
    s.h.core.commands.pause(sent.runId, 'local-desktop');
    expect(s.h.status(sent.runId)).toBe('running');
    s.gate.release?.();
    await done;
    expect(s.h.status(sent.runId)).toBe('paused');
    expect(s.gate.signals[0]?.aborted).toBe(false);
    s.h.core.commands.resume(sent.runId, 'local-desktop');
    expect(s.h.status(sent.runId)).toBe('queued');
    s.h.core.scheduler.pass();
    await until(() => s.h.status(sent.runId) === 'completed', 'resumed run');
  });

  it('L24b AC 10: a hold that ends while the drive still stops gives the run a new drive', async () => {
    const s = setup([{ calls: [{ name: 'shell', args: {} }] }, { text: ['end'] }], {
      holdTools: true,
    });
    const { runId } = s.h.send(s.conversationId, 'work there');
    const done = s.driver.start(runId);
    await until(() => s.gate.calls.length === 1, 'tool call');
    s.h.core.transitions.apply(runId, 'condition', 'system', { holdReason: 'offline' });
    const statuses: string[] = [];
    s.ports.limits.leaveRunning = () => {
      statuses.push(s.h.status(runId));
      s.h.core.scheduler.pass();
      statuses.push(s.h.status(runId));
    };
    s.gate.release?.();
    await done;
    expect(statuses.slice(0, 2)).toEqual(['held', 'running']);
    expect(s.h.status(runId)).toBe('completed');
    expect(s.messages(runId).at(-1)?.text).toBe('end');
  });

  it('L06 AC 9: stop cuts the tool step (its signal aborts) and leaves the run `cancelled` with partial text kept', async () => {
    const s = setup([{ text: ['so far'], calls: [{ name: 'shell', args: { command: 'x' } }] }], {
      holdTools: true,
    });
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    await until(() => s.gate.calls.length === 1, 'tool call');
    s.h.core.commands.stop({ runId: sent.runId }, 'local-desktop');
    await done;
    expect(s.gate.signals[0]?.aborted).toBe(true);
    expect(s.h.run(sent.runId)).toMatchObject({
      status: 'cancelled',
      error_code: 'run.user_stopped',
    });
    expect(s.messages(sent.runId)).toEqual([
      expect.objectContaining({ status: 'stopped', text: 'so far' }),
    ]);
  });

  it('L06 AC 34: the step limit raises a `limit` approval; `continue` returns the run to `running`', async () => {
    let steps = 0;
    const s = setup([{ calls: [{ name: 'read_file', args: {} }] }, { text: ['end'] }], {
      step: () => (++steps === 2 ? { kind: 'approval', limit: 'steps' } : { kind: 'ok' }),
    });
    const sent = s.h.send(s.conversationId, 'loop');
    const done = s.driver.start(sent.runId);
    await until(() => s.h.status(sent.runId) === 'waiting_approval', 'limit approval');
    expect(s.raised).toEqual([{ kind: 'limit', runId: sent.runId }]);
    s.h.core.transitions.apply(sent.runId, 'answered', 'local-desktop');
    await done;
    expect(s.h.status(sent.runId)).toBe('completed');
  });

  it('L06 AC 34: `stop` on the limit approval cancels the run', async () => {
    const s = setup([{ text: ['x'] }], { step: () => ({ kind: 'approval', limit: 'steps' }) });
    const sent = s.h.send(s.conversationId, 'loop');
    const done = s.driver.start(sent.runId);
    await until(() => s.h.status(sent.runId) === 'waiting_approval', 'limit approval');
    s.h.core.transitions.apply(sent.runId, 'budget_stop', 'local-desktop', {
      errorCode: 'limit.reached',
    });
    await done;
    expect(s.h.status(sent.runId)).toBe('cancelled');
    expect(s.messages(sent.runId)[0]?.status).toBe('stopped');
  });

  it('L06 AC 36: crossing the run budget asks (`budget` approval); `extend` runs the call', async () => {
    const s = setup([{ text: ['paid'] }], { budget: () => 'ask' });
    const sent = s.h.send(s.conversationId, 'spend');
    const done = s.driver.start(sent.runId);
    await until(() => s.h.status(sent.runId) === 'waiting_approval', 'budget approval');
    expect(s.raised).toEqual([{ kind: 'budget', runId: sent.runId }]);
    expect(s.script.count()).toBe(0);
    s.h.core.transitions.apply(sent.runId, 'answered', 'local-desktop');
    await done;
    expect(s.h.status(sent.runId)).toBe('completed');
    expect(s.script.count()).toBe(1);
  });

  it('L09 AC 44: the output clamp lowers the call`s max output tokens and raises no approval', async () => {
    const s = setup([{ text: ['short'] }], { clamp: 5_000 });
    const sent = s.h.send(s.conversationId, 'hi');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({ status: 'completed' });
    expect(s.script.seen[0]?.model.maxOutputTokens).toBe(5_000);
    expect(s.raised).toEqual([]);
  });

  it('L09 AC 44: a clamp above the asked cap never widens it', async () => {
    const s = setup([{ text: ['short'] }], { clamp: 64_000 });
    const sent = s.h.send(s.conversationId, 'hi');
    await s.driver.start(sent.runId);
    expect(s.script.seen[0]?.model.maxOutputTokens).toBeNull();
  });

  it('L06 AC 36: crossing the agent-day budget holds the run `budget` with no approval', async () => {
    const s = setup([{ text: ['never'] }], { budget: () => 'hold' });
    const sent = s.h.send(s.conversationId, 'spend');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    expect(s.raised).toEqual([]);
    expect(s.script.count()).toBe(0);
  });

  it('L06 AC 69: a usage limit with no reset holds the run `usage-limit` until a resume', async () => {
    const s = setup([{ error: new KodaError('provider.billing') }, { text: ['back'] }]);
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({
      status: 'held',
      hold_reason: 'usage-limit',
      hold_until: null,
    });
    s.h.clock.advance(3_600_000);
    s.h.core.scheduler.pass();
    expect(s.h.status(sent.runId)).toBe('held');
    s.h.core.commands.resume(sent.runId, 'local-desktop');
    s.h.core.scheduler.pass();
    await until(() => s.h.status(sent.runId) === 'completed', 'resumed run');
  });

  it('L07 AC 17: one overflow reassembly is the final attempt even on a second overflow', async () => {
    const error = new KodaError('provider.context_overflow');
    const s = setup([{ error }, { error }]);
    let retried = 0;
    s.ports.assembler.overflow = async (runId) => {
      retried++;
      return assembled(runId);
    };
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(retried).toBe(1);
    expect(s.script.count()).toBe(2);
    expect(s.h.run(sent.runId)).toMatchObject({
      status: 'failed',
      error_code: 'context.window_exceeded',
    });
  });
  describe('calls at the same time (L09 §5.13, R5755)', () => {
    /** A budget that has nothing left as long as the other calls are on their way. */
    const others = (_call: unknown, signal: AbortSignal) =>
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));

    it('L09 §5.13: a call counts until it ended, and a retry gives the last one back before its pause', async () => {
      const held: number[] = [];
      const count = () => s.reservations.filter((state) => state === 'held').length;
      const s = setup(
        [{ error: new KodaError('provider.overloaded') }, { calls: [{ name: 'x', args: {} }] }, {}],
        { admit: () => void held.push(count()) },
      );
      const sent = s.h.send(s.conversationId, 'go');
      await until(() => s.reservations.length === 1 && count() === 0, 'given back');
      expect(s.script.count()).toBe(1);
      s.h.clock.advance(60_000);
      await until(() => s.h.status(sent.runId) === 'completed', 'the end');
      expect(s.reservations).toEqual(['given back', 'given back', 'given back']);
      // Nothing of this run was on its way when it asked again.
      expect(held).toEqual([0, 0, 0]);
    });

    it('L09 §5.13: a stop ends the wait of a call for the others, and no vendor is asked', async () => {
      const s = setup([{ text: ['never'] }], { admit: others });
      const sent = s.h.send(s.conversationId, 'go');
      await until(() => s.h.status(sent.runId) === 'running', 'running');
      s.driver.abort(sent.runId, 'stop');
      s.h.core.transitions.apply(sent.runId, 'stop', 'local-desktop');
      await until(() => s.h.status(sent.runId) === 'cancelled', 'cancelled');
      expect(s.script.count()).toBe(0);
      expect(s.raised).toEqual([]);
    });

    it('L09 §5.13: a steer ends the wait too, and the run asks again with it', async () => {
      let first = true;
      const s = setup([{ text: ['with the steer'] }], {
        admit: (call, signal) => {
          if (!first) return;
          first = false;
          return others(call, signal);
        },
      });
      const sent = s.h.send(s.conversationId, 'go');
      await until(() => !first, 'waiting');
      s.h.send(s.conversationId, 'and quickly', 'local-desktop', { delivery: 'steer' });
      await until(() => s.h.status(sent.runId) === 'completed', 'the end');
      expect(s.script.count()).toBe(1);
      expect(s.raised).toEqual([]);
    });
  });

  it('a non-retryable provider failure fails the run with its code (row 26)', async () => {
    const s = setup([{ error: new KodaError('provider.context_overflow') }]);
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({
      status: 'failed',
      error_code: 'provider.context_overflow',
    });
    expect(s.messages(sent.runId)[0]?.status).toBe('failed');
    expect(
      s.h.db.conn.prepare("select status, error_code from steps where kind = 'model'").get(),
    ).toEqual({ status: 'failed', error_code: 'provider.context_overflow' });
  });

  it.each(['provider.usage_limit', 'provider.model_unavailable'] as const)(
    'L04 AC 12: %s can move to another model on the same connection',
    async (code) => {
      const routing: NonNullable<RunnerPorts['routing']> = {
        select: ({ modelId, effort }, unavailable) =>
          unavailable?.has('account')
            ? null
            : {
                modelId,
                credentialId: 'account',
                cooldownUntil: null,
                connectionId: 'local',
                effort,
              },
        fallbacks: () => [{ modelId: 'local:fallback', allowCrossing: false }],
        crosses: () => false,
        permitted: () => true,
        limit: (_model, _code, hint) => hint,
        rejectCredential: () => {
          throw new Error('unexpected auth failure');
        },
      };
      const s = setup([{ error: new KodaError(code) }, { text: ['done'] }], { routing });
      const sent = s.h.send(s.conversationId, 'hi');
      await s.driver.start(sent.runId);
      expect(s.h.run(sent.runId)).toMatchObject({
        status: 'completed',
        model_id: 'local:fallback',
      });
      expect(s.script.seen).toHaveLength(2);
      expect(s.script.seen[1]?.model.modelId).toBe('local:fallback');
    },
  );

  it.each(['credential', 'model'])(
    'L04 AC 42: discard a broken answer before %s fallback',
    async (fallback) => {
      const routing: NonNullable<RunnerPorts['routing']> = {
        select: ({ modelId, effort }, unavailable) => {
          const first = unavailable?.has('one') ?? false;
          if (first && fallback === 'model') return null;
          return {
            modelId,
            credentialId: first ? 'two' : 'one',
            connectionId: 'local',
            effort,
            cooldownUntil: null,
          };
        },
        fallbacks: () => [{ modelId: 'local:fallback', allowCrossing: false }],
        crosses: () => false,
        permitted: () => true,
        limit: (_model, _code, hint) => hint,
        rejectCredential: () => {
          throw new Error('unexpected auth failure');
        },
      };
      const s = setup(
        [
          {
            error: new KodaError('provider.timeout', { retryable: false }),
            partial: 'partial'.repeat(3_000),
          },
          { text: ['done'] },
        ],
        { routing },
      );
      const sent = s.h.send(s.conversationId, 'hi');
      await s.driver.start(sent.runId);
      expect(s.h.run(sent.runId)).toMatchObject({ status: 'completed' });
      expect(s.messages(sent.runId)).toMatchObject([{ text: 'done' }]);
      expect(
        s.h.db.conn
          .prepare("select blocks_end from steps where run_id=? and kind='model' order by ord")
          .pluck()
          .all(sent.runId),
      ).toEqual([0, 1]);
    },
  );

  it('a transient failure before any text is retried with a new attempt key (L04 §5.10)', async () => {
    const s = setup([{ error: new KodaError('provider.overloaded') }, { text: ['fine'] }]);
    const sent = s.h.send(s.conversationId, 'hello');
    const done = s.driver.start(sent.runId);
    await until(() => s.script.count() === 1, 'first attempt');
    await tick();
    s.h.clock.advance(1_000);
    await done;
    expect(s.h.status(sent.runId)).toBe('completed');
    expect(s.script.seen.map((t) => t.idempotencyKey.split(':')[2])).toEqual(['0', '1']);
  });

  it('L04 AC 42, L09 AC 44: the retry respects a new hold and a clamp cannot widen the cap', async () => {
    let checks = 0;
    const s = setup(
      [
        { error: new KodaError('provider.overloaded') },
        { error: new KodaError('provider.overloaded') },
        { text: ['unreachable'] },
      ],
      { budget: () => (++checks === 3 ? 'hold' : 'ok'), clamp: 64_000 },
    );
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    for (const expected of [1, 2]) {
      await until(() => s.script.count() === expected, 'retry');
      await tick();
      s.h.clock.advance(2_000);
    }
    await done;
    expect(s.h.run(sent.runId)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    expect(s.script.seen.map((t) => t.model.maxOutputTokens)).toEqual([null, null]);
  });

  it('L04 AC 11: a chat gets four jittered retries and a distinct ledger key per attempt', async () => {
    const transient = { error: new KodaError('provider.overloaded') };
    const s = setup([transient, transient, transient, transient, { text: ['ready'] }]);
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    const random = seededRandom(42);
    for (let retry = 1; retry <= 4; retry++) {
      await until(() => s.script.count() === retry);
      await tick();
      const delay = Math.floor(random() * (1_000 * 2 ** (retry - 1) + 1));
      s.h.clock.advance(delay - 1);
      await tick();
      expect(s.script.count()).toBe(retry);
      s.h.clock.advance(1);
      await tick();
      expect(s.script.count()).toBe(retry + 1);
    }
    await done;
    expect(s.h.status(sent.runId)).toBe('completed');
    expect(new Set(s.script.seen.map((t) => t.idempotencyKey)).size).toBe(5);
  });

  it('L04 §5.10: stopping in backoff cancels the open step without another request', async () => {
    const s = setup([{ error: new KodaError('provider.overloaded') }, { text: ['unreachable'] }]);
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    await until(() => s.script.count() === 1);
    await tick();
    s.h.core.commands.stop({ runId: sent.runId }, 'local-desktop');
    await done;
    s.h.clock.advance(60_000);
    expect(s.script.count()).toBe(1);
    expect(
      s.h.db.conn.prepare('select status from steps where run_id = ?').get(sent.runId),
    ).toMatchObject({ status: 'cancelled' });
  });

  it('the kill switch (A) cuts the call in flight; the run is `paused` and its message stopped', async () => {
    const s = setup([{ hold: true, text: ['half'] }]);
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    await until(() => s.messages(sent.runId).length === 1 && s.script.count() === 1, 'stream');
    s.h.core.transitions.apply(sent.runId, 'kill', 'system');
    s.driver.abortAll('kill');
    await done;
    expect(s.h.status(sent.runId)).toBe('paused');
    expect(s.messages(sent.runId)[0]?.status).toBe('stopped');
  });

  it('L06 row 32: a graceful quit interrupts the running run after cutting its call', async () => {
    const s = setup([{ hold: true }]);
    const sent = s.h.send(s.conversationId, 'go');
    void s.driver.start(sent.runId);
    await until(() => s.script.count() === 1, 'stream');
    await s.driver.quit();
    expect(s.h.status(sent.runId)).toBe('interrupted');
    expect(s.driver.driving()).toEqual([]);
  });

  it('a Core closed under a running run ends the drive without throwing (no database to write)', async () => {
    const s = setup([{ hold: true, text: ['half'] }]);
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    await until(() => s.messages(sent.runId).length === 1 && s.script.count() === 1, 'stream');
    s.h.db.close();
    expect(() => s.driver.close()).not.toThrow();
    await expect(done).resolves.toBeUndefined();
    expect(s.driver.driving()).toEqual([]);
  });

  it('adv-m3 engine #5 / row 27: a rate limit with a reset hint holds `usage-limit` until it; the pass after it runs the run', async () => {
    const reset = 1_000_000;
    const s = setup([
      {
        error: new KodaError('provider.rate_limited', { retryable: false }),
        failed: { usageEventId: useId(9), resetAt: Date.UTC(2026, 0, 1) + reset },
      },
      { text: ['back'] },
    ]);
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({
      status: 'held',
      hold_reason: 'usage-limit',
      hold_until: Date.UTC(2026, 0, 1) + reset,
    });
    s.h.core.scheduler.pass();
    expect(s.h.status(sent.runId)).toBe('held');
    s.h.clock.set(Date.UTC(2026, 0, 1) + reset);
    s.h.core.scheduler.pass();
    await until(() => s.h.status(sent.runId) === 'completed', 'run after the reset');
  });

  it('adv-m3 engine #5 / row 31: a locked vault holds `credentials`, an unreachable provider `offline`', async () => {
    for (const [code, reason] of [
      ['vault.locked', 'credentials'],
      ['provider.unreachable', 'offline'],
    ] as const) {
      const s = setup([{ error: new KodaError(code, { retryable: false }) }]);
      const sent = s.h.send(s.conversationId, 'hello');
      await s.driver.start(sent.runId);
      expect(s.h.run(sent.runId)).toMatchObject({ status: 'held', hold_reason: reason });
      expect(s.messages(sent.runId)[0]?.status).toBe('stopped');
      close?.();
      s.h.close();
      h = undefined;
      close = undefined;
    }
  });

  it('adv-m3 engine #13: a failed call is linked from its step and appends `usage.recorded`', async () => {
    const s = setup([
      {
        error: new KodaError('provider.auth_failed'),
        failed: { usageEventId: useId(7), resetAt: null },
      },
    ]);
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(
      s.h.db.conn.prepare("select status, usage_event_id from steps where kind = 'model'").get(),
    ).toEqual({ status: 'failed', usage_event_id: useId(7) });
    const recorded = s.h.db.conn
      .prepare("select count(*) from session_events where run_id = ? and type = 'usage.recorded'")
      .pluck()
      .get(sent.runId);
    expect(recorded).toBe(1);
  });

  it('adv-m3 engine #8: an `error` finish fails the run (provider.bad_response), never `completed`', async () => {
    const s = setup([{ text: ['half an answer'], stop: 'error' }]);
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({
      status: 'failed',
      error_code: 'provider.bad_response',
    });
    expect(s.messages(sent.runId)[0]).toMatchObject({ status: 'failed', text: 'half an answer' });
    // L06 §5.11: the answer ends with the reason.
    const blocks = s.h.db.conn
      .prepare("select blocks from messages where run_id = ? and author_kind = 'agent'")
      .pluck()
      .get(sent.runId) as string;
    expect(JSON.parse(blocks)).toMatchObject([
      { type: 'text', markdown: 'half an answer' },
      { type: 'error', code: 'provider.bad_response' },
    ]);
    expect(
      s.h.db.conn.prepare("select status, usage_event_id from steps where kind = 'model'").get(),
    ).toEqual({ status: 'failed', usage_event_id: useId(1) });
  });

  it('adv-m3 engine #8: a refusal fails `provider.content_filtered`; a cut answer fails `limit.reached`', async () => {
    const refused = setup([{ text: ['no'], stop: 'refusal' }]);
    const a = refused.h.send(refused.conversationId, 'hello');
    await refused.driver.start(a.runId);
    expect(refused.h.run(a.runId)).toMatchObject({
      status: 'failed',
      error_code: 'provider.content_filtered',
    });
    close?.();
    refused.h.close();
    h = undefined;
    close = undefined;
    const cut = setup([{ text: ['a very long'], stop: 'max-steps' }]);
    const b = cut.h.send(cut.conversationId, 'hello');
    await cut.driver.start(b.runId);
    expect(cut.h.run(b.runId)).toMatchObject({ status: 'failed', error_code: 'limit.reached' });
    expect(JSON.parse(String(cut.h.run(b.runId)['error_params']))).toEqual({
      limit: 'max_output_tokens',
    });
  });

  it('adv-m3 engine #8: a `length` finish with complete tool calls runs them and goes on', async () => {
    const s = setup([
      { calls: [{ name: 'read_file', args: { path: 'a' } }], stop: 'max-steps' },
      { text: ['done'] },
    ]);
    const sent = s.h.send(s.conversationId, 'read');
    await s.driver.start(sent.runId);
    expect(s.gate.calls).toHaveLength(1);
    expect(s.h.status(sent.runId)).toBe('completed');
  });

  it('adv-m3 engine #11 / row 16a: a steer while an `outcome_unknown` approval is pending leaves agent inputs open', async () => {
    const s = setup([{ hold: true, text: ['x'] }, { text: ['after'] }], { steerWaits: true });
    const sent = s.h.send(s.conversationId, 'go');
    const done = s.driver.start(sent.runId);
    await until(() => s.script.count() === 1, 'stream');
    s.h.send(s.conversationId, 'steer', 'local-desktop', { delivery: 'steer' });
    await done;
    expect(s.superseded).toEqual([sent.runId]);
    expect(s.inputsCancelled).toEqual([]);
  });

  it('adv-m3 engine #12: a failure before the loop (agent facts) fails the run instead of leaving it running', async () => {
    const s = setup([{ text: ['never'] }], { agentsThrow: true });
    const sent = s.h.send(s.conversationId, 'hello');
    await s.driver.start(sent.runId);
    expect(s.h.run(sent.runId)).toMatchObject({ status: 'failed', error_code: 'agent.not_found' });
    expect(s.driver.driving()).toEqual([]);
  });

  it('adv-m3 engine #17: a message opened for a rehydrated call before the drive is the drive`s first message', async () => {
    const s = setup([{ text: ['answer'] }]);
    const sent = s.h.send(s.conversationId, 'hi');
    const early = s.driver.openMessage(sent.runId, s.agentId);
    expect(s.driver.messageOf(sent.runId)).toBe(early);
    expect(s.driver.openMessage(sent.runId, s.agentId)).toBe(early);
    await s.driver.start(sent.runId);
    expect(s.messages(sent.runId)).toEqual([
      expect.objectContaining({ id: early, status: 'complete', text: 'answer' }),
    ]);
  });

  it('one driver per run: a second start and an answer that returns the run to `running` while it is driven add no model call', async () => {
    const s = setup(
      [{ calls: [{ name: 'read_file', args: { path: '.env' } }] }, { text: ['ok'] }],
      {
        holdTools: true,
      },
    );
    const sent = s.h.send(s.conversationId, 'read it');
    const first = s.driver.start(sent.runId);
    const second = s.driver.start(sent.runId);
    await until(() => s.gate.calls.length === 1, 'tool call');
    // The pipeline asked (row 6) and the person answered (row 9): the transition starts the
    // driver after commit, which must be a no-op for the run being driven.
    s.h.core.transitions.apply(sent.runId, 'approval_requested', 'system');
    s.h.core.transitions.apply(sent.runId, 'answered', 'local-desktop', { slotFree: true });
    expect(s.driver.driving()).toEqual([sent.runId]);
    void s.driver.start(sent.runId);
    s.gate.release?.();
    await Promise.all([first, second]);
    await until(() => s.driver.driving().length === 0, 'drive ended');
    expect(s.h.status(sent.runId)).toBe('completed');
    expect(s.script.count()).toBe(2);
    expect(s.script.maxInFlight()).toBe(1);
    const steps = s.h.db.conn
      .prepare("select count(*) from steps where run_id = ? and kind = 'model'")
      .pluck()
      .get(sent.runId);
    expect(steps).toBe(2);
  });

  it('L09 §5.12: consecutive failed calls raise a `limit` approval before the model goes on', async () => {
    const s = setup([{ calls: [{ name: 'read_file', args: {} }] }, { text: ['end'] }], {
      afterTool: () => ({ kind: 'approval', limit: 'consecutive_failures' }),
    });
    const sent = s.h.send(s.conversationId, 'try');
    const done = s.driver.start(sent.runId);
    await until(() => s.h.status(sent.runId) === 'waiting_approval', 'limit approval');
    expect(s.raised).toEqual([{ kind: 'limit', runId: sent.runId }]);
    expect(s.script.count()).toBe(1);
    s.h.core.transitions.apply(sent.runId, 'answered', 'local-desktop');
    await done;
    expect(s.h.status(sent.runId)).toBe('completed');
  });

  it('adv-m3 renderer #17: a step cut by a steer closes `cancelled` with its ledger row', async () => {
    const s = setup([{ hold: true, text: ['partial'], cutRow: useId(42) }, { text: ['after'] }]);
    const sent = s.h.send(s.conversationId, 'write');
    const done = s.driver.start(sent.runId);
    await until(() => s.script.count() === 1 && s.messages(sent.runId).length === 1, 'stream');
    s.h.send(s.conversationId, 'shorter', 'local-desktop', { delivery: 'steer' });
    await done;
    const first = s.h.db.conn
      .prepare(
        "select status, usage_event_id from steps where run_id = ? and kind = 'model' order by ord",
      )
      .get(sent.runId);
    expect(first).toEqual({ status: 'cancelled', usage_event_id: useId(42) });
  });

  it('adv-m3 r2 N3: a fresh drive waits for a pending `run_again` before the next model step', async () => {
    let finish: () => void = () => undefined;
    const again = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const s = setup([{ text: ['after the rerun'] }], { againSettled: () => again });
    const sent = s.h.send(s.conversationId, 'go on');
    const driving = s.driver.start(sent.runId);
    for (let i = 0; i < 20; i += 1) await tick();
    // The re-execution is still running: the model is not called with a placeholder.
    expect(s.script.count()).toBe(0);
    finish();
    await driving;
    expect(s.script.count()).toBe(1);
    expect(s.h.status(sent.runId)).toBe('completed');
  });
});

it('L15 AC 17 / L15 AC 18: projects only the producing step’s UI onto its open message', async () => {
  const s = setup([{ calls: [{ name: 'mcp__widget__read', args: {} }] }, { text: ['done'] }]);
  const sent = s.h.send(s.conversationId, 'open');
  const log = s.driver.toolLog;
  s.ports.tools.runStep = async ([call]) => {
    if (!call) throw new Error('missing call');
    s.h.db.write((tx) => {
      log.openToolStep(tx, { runId: call.runId, stepId: call.stepId, sessionId: call.sessionId });
      log.setStepStatus(tx, call.stepId, 'done', 1);
      const app = {
        type: 'mcp-app' as const,
        toolCallId: call.stepId,
        serverId: s.h.ctx.ids.next('mcp'),
        resourceUri: 'ui://example',
        frameBlobId: 'blb_' + 'a'.repeat(64),
      };
      log.recordBlocks?.(tx, call, [
        app,
        { ...app, toolCallId: s.h.ctx.ids.next('stp') },
        { type: 'text', markdown: 'foreign' },
      ]);
      log.recordBlocks?.(tx, { ...call, sessionId: s.h.ctx.ids.next('ses') }, [app]);
    });
    return [{ status: 'done', modelResult: 'safe', errorCode: null }];
  };
  await s.driver.start(sent.runId);
  const rows = s.h.db.conn
    .prepare(
      "select step_id,json_extract(payload,'$.block.toolCallId') as origin from session_events where run_id=? and type='message.block_closed' order by seq",
    )
    .all(sent.runId);
  expect(rows).toEqual([
    { step_id: expect.stringMatching(/^stp_/), origin: expect.stringMatching(/^stp_/) },
    { step_id: null, origin: null },
  ]);
});

it('L08 §5.10 / R3036: a native forge result appends only validated cards from this session and producing tool', async () => {
  const s = setup([{ calls: [{ name: 'issue_get', args: { number: 7 } }] }, { text: ['done'] }]);
  const sent = s.h.send(s.conversationId, 'read issue');
  const log = s.driver.toolLog;
  const repoId = s.h.ctx.ids.next('rep');
  const tree = s.h.ctx.ids.next('wtr');
  s.ports.tools.runStep = async ([call]) => {
    if (!call) throw new Error('missing call');
    s.h.db.write((tx) => {
      tx.conn
        .prepare(
          "insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at) values(?,'/project','repo','org','sha1','main',0,0)",
        )
        .run(repoId);
      tx.conn
        .prepare(
          "insert into worktrees(id,repo_id,name,path,branch,base_branch,state,created_at,updated_at) values(?,?,'topic','/project','topic','main','ready',0,0)",
        )
        .run(tree, repoId);
      tx.conn
        .prepare(
          "update conversations set worktree_id=?,kind='session',active_session_id=? where id=?",
        )
        .run(tree, call.sessionId, s.conversationId);
      tx.conn
        .prepare(
          `insert into tool_definitions(name,origin,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
   values('issue_get','native','forge','Read issue','{}','["read","network"]',60000,300000,?,25,0)`,
        )
        .run('a'.repeat(64));
      log.openToolStep(tx, { runId: call.runId, stepId: call.stepId, sessionId: call.sessionId });
      tx.conn
        .prepare(
          `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,status,view_kind,requested_at,decision,integration_account_id)
    values(?,?,?,?,'issue_get','{"number":7}',?,'["read","network"]','done','tool',0,'allow',?)`,
        )
        .run(
          call.stepId,
          call.runId,
          call.sessionId,
          call.agentId,
          'b'.repeat(64),
          s.h.ctx.ids.next('acc'),
        );
      log.setStepStatus(tx, call.stepId, 'done', 1);
      const own = { type: 'issue' as const, repoId, number: 7 };
      log.recordBlocks?.(tx, call, [
        own,
        { ...own, number: 0 },
        { ...own, repoId: s.h.ctx.ids.next('rep') },
        { ...own, type: 'pull-request' },
        { type: 'ci', repoId, pipelineId: 'other' },
      ]);
      log.recordBlocks?.(tx, { ...call, agentId: s.h.ctx.ids.next('agt') }, [own]);
      tx.conn.prepare("update tool_definitions set origin='mcp' where name='issue_get'").run();
      log.recordBlocks?.(tx, call, [own]);
    });
    return [{ status: 'done', modelResult: 'safe', errorCode: null }];
  };
  await s.driver.start(sent.runId);
  const rows = s.h.db.conn
    .prepare(
      `select step_id,json_extract(payload,'$.block.repoId') as repo,json_extract(payload,'$.block.number') as n
 from session_events where run_id=? and type='message.block_closed' and step_id is not null`,
    )
    .all(sent.runId);
  expect(rows).toEqual([{ step_id: expect.stringMatching(/^stp_/), repo: repoId, n: 7 }]);
});

it('L17 §5.12: a task created by a run appears once in its reply, and no other tool may post one', async () => {
  const s = setup([{ calls: [{ name: 'task_create', args: {} }] }, { text: ['done'] }]);
  const sent = s.h.send(s.conversationId, 'make a task');
  const log = s.driver.toolLog;
  const taskId = s.h.ctx.ids.next('tsk');
  s.ports.tools.runStep = async ([call]) => {
    if (!call) throw new Error('missing call');
    s.h.db.write((tx) => {
      tx.conn
        .prepare(
          `insert into tool_definitions(name,origin,group_key,description,input_schema,classes,timeout_ms,timeout_max_ms,definition_hash,token_estimate,updated_at)
   values('task_create','native','tasks','Create a task','{}','["write"]',60000,300000,?,25,0)`,
        )
        .run('a'.repeat(64));
      log.openToolStep(tx, { runId: call.runId, stepId: call.stepId, sessionId: call.sessionId });
      tx.conn
        .prepare(
          `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,status,view_kind,requested_at,decision)
    values(?,?,?,?,'task_create','{}',?,'["write"]','done','block',0,'allow')`,
        )
        .run(call.stepId, call.runId, call.sessionId, call.agentId, 'b'.repeat(64));
      log.setStepStatus(tx, call.stepId, 'done', 1);
      const card = { type: 'task' as const, taskId };
      log.recordBlocks?.(tx, call, [card, { type: 'text', markdown: 'not a card' }]);
      log.recordBlocks?.(tx, { ...call, agentId: s.h.ctx.ids.next('agt') }, [card]);
      tx.conn.prepare("update tool_definitions set origin='mcp' where name='task_create'").run();
      log.recordBlocks?.(tx, call, [card]);
    });
    return [{ status: 'done', modelResult: 'safe', errorCode: null }];
  };
  await s.driver.start(sent.runId);
  const rows = s.h.db.conn
    .prepare(
      `select json_extract(payload,'$.block.type') as type,json_extract(payload,'$.block.taskId') as task
 from session_events where run_id=? and type='message.block_closed' and step_id is not null`,
    )
    .all(sent.runId);
  expect(rows).toEqual([{ type: 'task', task: taskId }]);
});

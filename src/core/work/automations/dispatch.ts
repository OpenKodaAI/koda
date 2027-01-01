import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import type { AutomationsCtx } from './context';
import { unconfirmed } from './enable';
import { endRun, settle, type Outcome } from './finish';
import { identityOf, readPayload, type Payload } from './identity';
import { createPrechecks } from './precheck-step';
import { expandPrompt, handoffOf } from './prompt';
import type { RunStarted } from './ports';
import {
  patchAutomation,
  patchRun,
  readAutomation,
  readRunRow,
  type AutomationRow,
  type RunRow,
} from './rows';

/**
 * Starts the queued runs of an automation, one at a time (L18 §4.2, §5.2). A row is queued before
 * anything happens and becomes `running` in the transaction that creates its L06 run, so a Core
 * that stops anywhere in between starts it once at the next boot.
 */

const RETRY = 30_000;
/** Somebody asks for these by name, also while the automation is off. */
const BY_HAND: ReadonlySet<RunRow['cause']> = new Set(['manual', 'test']);
const NEXT = `select * from automation_runs where automation_id = ? and status = ?
  order by cause = 'catch-up' desc, scheduled_at, created_at, rowid limit 1`;

const fail = (error: unknown): Outcome => {
  const { code } = asKodaError(error);
  return { status: 'failed', code };
};

/** `follow` is told of each L06 run that started. */
export function createDispatcher(ctx: AutomationsCtx, follow: (runId: string) => void) {
  const { db } = ctx;
  const next = db.conn.prepare<[string, string], RunRow>(NEXT);
  const working = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const retries = new Map<string, () => void>();
  /** By automation: what the precheck of a run said that waits for its busy conversation (§5.4). */
  const passed = new Map<string, { runId: string; output: string }>();
  let stopped = true;

  const current = (run: RunRow) => {
    const row = readRunRow(db.conn, run.id);
    return !stopped && row && row.ended_at === null && row.status !== 'running' ? row : null;
  };
  const prechecks = createPrechecks(ctx, (run) => current(run) !== null);

  /** What changed since the trigger was accepted. */
  function obstacle(automation: AutomationRow, cause: RunRow['cause']): Outcome | null {
    if (ctx.killSwitch.isEngaged()) return { status: 'skipped', reason: 'kill-switch' };
    const agent = automation.agent_id === null ? undefined : ctx.agents.get(automation.agent_id);
    if (!agent) return { status: 'failed', code: 'automation.agent_missing' };
    if (agent.state === 'archived') return { status: 'failed', code: 'agent.archived' };
    if (agent.state === 'paused') return { status: 'skipped', reason: 'agent-paused' };
    // Turned off, or written by somebody else and not reviewed since (R4640).
    const unseen = automation.paused_reason === 'import' || unconfirmed(automation);
    if (unseen || (automation.enabled === 0 && !BY_HAND.has(cause))) return { status: 'cancelled' };
    return null;
  }

  async function payloadOf(run: RunRow): Promise<Payload | null> {
    if (run.payload_blob === null) return null;
    const json = await ctx.payloads.read(run.payload_blob);
    // Never without it: the run would follow the owner's rules on a stranger's behalf.
    if (json === null) throw new KodaError('core.internal', { detail: 'payload is gone' });
    return readPayload(json);
  }

  function conversationOf(tx: WriteTx, automation: AutomationRow, agentId: string): string {
    const { id, name, host_id: hostId } = automation;
    const conversationId =
      automation.run_conversation_id ??
      ctx.engine.open(tx, { automationId: id, agentId, name, hostId });
    if (automation.run_conversation_id === null)
      patchAutomation(tx.conn, id, { run_conversation_id: conversationId });
    ctx.engine.setModel(tx, conversationId, automation.model_id);
    return conversationId;
  }

  function request(
    tx: WriteTx,
    automation: AutomationRow,
    run: RunRow,
    agentId: string,
    input: { payload: Payload | null; precheck: string },
  ): RunStarted {
    const external = automation.payload_is_request === 1 && input.payload !== null;
    const handoff = external ? null : handoffOf(tx.conn, automation, ctx.engine);
    const asked = {
      ...identityOf(automation, run, input.payload, handoff?.tainted ?? false),
      automationId: automation.id,
      automationRunId: run.id,
      agentId,
      text: expandPrompt(ctx, { automation, external, handoff, ...input }),
    };
    if (external) return ctx.engine.startExternal(tx, asked);
    return ctx.engine.start(tx, {
      ...asked,
      conversationId: conversationOf(tx, automation, agentId),
    });
  }

  /** False when it has to wait for the end of another run. */
  function begin(run: RunRow, input: { payload: Payload | null; precheck: string }): boolean {
    return db.write((tx) => {
      const automation = readAutomation(tx.conn, run.automation_id);
      const row = readRunRow(tx.conn, run.id);
      if (!automation || !row || row.ended_at !== null || row.status === 'running') return true;
      const blocked = obstacle(automation, row.cause);
      if (blocked || automation.agent_id === null) {
        endRun(ctx, tx, run.id, blocked ?? { status: 'cancelled' });
        return true;
      }
      const started = request(tx, automation, row, automation.agent_id, input);
      if (started.status === 'refused') {
        if (started.code === 'conversation.busy') return false;
        endRun(
          ctx,
          tx,
          run.id,
          started.code === 'guardrail.killed'
            ? { status: 'skipped', reason: 'kill-switch' }
            : { ...started, status: 'failed' },
        );
        return true;
      }
      if (started.status === 'skipped') {
        endRun(ctx, tx, run.id, started);
        return true;
      }
      patchRun(tx.conn, run.id, {
        status: 'running',
        started_at: row.started_at ?? ctx.clock.now(),
        run_id: started.runId,
        session_id: started.sessionId,
      });
      ctx.runEvent(tx, automation, run.id, { kind: 'started' });
      tx.afterCommit(() => follow(started.runId));
      ctx.touch(tx, automation.id);
      return true;
    });
  }

  function retryLater(automationId: string): void {
    retries.get(automationId)?.();
    const cancel = ctx.clock.setTimer(RETRY, () => {
      retries.delete(automationId);
      dispatch(automationId);
    });
    retries.set(automationId, cancel);
  }

  async function one(automationId: string): Promise<boolean> {
    if (next.get(automationId, 'running')) return false;
    // A precheck that a stopped Core left behind starts over.
    const run = next.get(automationId, 'prechecking') ?? next.get(automationId, 'queued');
    const automation = readAutomation(db.conn, automationId);
    if (!run || !automation) return false;
    try {
      const blocked = obstacle(automation, run.cause);
      if (blocked) {
        settle(ctx, run.id, blocked, {});
        return true;
      }
      if (automation.agent_id && !ctx.engine.ready(automation.agent_id, automation.model_id)) {
        retryLater(automationId);
        return false;
      }
      const payload = await payloadOf(run);
      const before = passed.get(automationId);
      passed.delete(automationId);
      const output =
        before?.runId === run.id ? before.output : await prechecks.run(automation, run);
      if (output === null || !current(run)) return true;
      const prepared = (await ctx.engine.prepare?.(automationId)) ?? true;
      if (!current(run)) return true;
      if (prepared && begin(run, { payload, precheck: output })) return true;
      passed.set(automationId, { runId: run.id, output });
      retryLater(automationId);
      return false;
    } catch (error) {
      if (stopped) return false;
      ctx.logger.warn('automation run could not start', {
        runId: run.id,
        code: asKodaError(error).code,
      });
      settle(ctx, run.id, fail(error), {});
      return true;
    }
  }

  async function drain(automationId: string): Promise<void> {
    for (;;) {
      again.delete(automationId);
      const more = await one(automationId);
      if (!stopped && (more || again.has(automationId))) continue;
      // In the same turn as the last look, so no call falls between the two.
      working.delete(automationId);
      return;
    }
  }

  function dispatch(automationId: string): void {
    if (stopped) return;
    if (working.has(automationId)) {
      again.add(automationId);
      return;
    }
    const work = drain(automationId).catch((error: unknown) => {
      working.delete(automationId);
      ctx.logger.warn('automation dispatch failed', { code: asKodaError(error).code });
    });
    working.set(automationId, work);
  }

  /** Everything that waits, at the start and when a model may have come within reach. */
  function dispatchAll(): void {
    const ids = db.conn
      .prepare(
        "select distinct automation_id from automation_runs where status in ('queued', 'prechecking')",
      )
      .pluck()
      .all() as string[];
    for (const id of ids) dispatch(id);
  }

  return {
    dispatch,
    dispatchAll,
    start() {
      stopped = false;
      dispatchAll();
    },
    /** Ends a run for a person, or because its automation goes away. */
    cancel(tx: WriteTx, run: RunRow, principal: Principal): boolean {
      if (!endRun(ctx, tx, run.id, { status: 'cancelled' })) return false;
      if (run.run_id !== null) ctx.engine.stop(run.run_id, principal, tx);
      tx.afterCommit(() => prechecks.stop(run.id));
      return true;
    },
    /** Resolves when nothing is being started. */
    async idle() {
      while (working.size > 0) await Promise.all(working.values());
    },
    async stop() {
      stopped = true;
      for (const cancel of retries.values()) cancel();
      retries.clear();
      prechecks.stopAll();
      await Promise.all(working.values());
    },
  };
}

export type Dispatcher = ReturnType<typeof createDispatcher>;

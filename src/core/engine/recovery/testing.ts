import type { RunState } from '@koda/contracts/entities/session';
import type { EngineHarness } from '../runs/testing';
import { createBootRecovery } from './boot';
import type { CallRunner, CallWaits, DriverHandle, OpenCalls } from './ports';
import { createRehydration } from './rehydrate';

/**
 * Test-only (imported by `*.test.ts` alone): boot recovery on S's engine harness with fakes of
 * the ports other packages implement — T's open calls (the L08 §4.1 rule over `tool_calls`), P's
 * reaper, A's request cancel, the approval waits and the run driver.
 */

const DIGEST = '0'.repeat(64);

export interface CallSeed {
  status: 'pending' | 'awaiting_approval' | 'running' | 'done';
  classes?: readonly string[];
  /** In a remote-effect, process or home-effect set (L08 §4.1). */
  unknownClass?: boolean;
  approvalId?: string | null;
  toolName?: string;
}

/** T's boot rule (`pipeline.recoverInterrupted`) and the `pending` cancel, over the tables. */
export function fakeOpenCalls(h: EngineHarness): OpenCalls & { raised: string[] } {
  const raised: string[] = [];
  const set = (stepId: string, status: string, error: string | null) =>
    h.db.write((tx) => {
      tx.conn
        .prepare('update tool_calls set status = ?, error_code = ? where step_id = ?')
        .run(status, error, stepId);
      tx.conn.prepare('update steps set status = ? where id = ?').run(status, stepId);
    });
  return {
    raised,
    classifyRunning() {
      const rows = h.db.conn
        .prepare("select step_id, unknown_class from tool_calls where status = 'running'")
        .all() as { step_id: string; unknown_class: number }[];
      return rows.map((row) => {
        const unknown = row.unknown_class === 1;
        set(row.step_id, unknown ? 'unknown' : 'failed', unknown ? null : 'run.interrupted');
        if (unknown) raised.push(row.step_id);
        return {
          stepId: row.step_id,
          status: unknown ? ('unknown' as const) : ('failed' as const),
        };
      });
    },
    cancelPending() {
      const ids = h.db.conn
        .prepare("select step_id from tool_calls where status = 'pending'")
        .pluck()
        .all() as string[];
      for (const id of ids) set(id, 'cancelled', null);
      return ids;
    },
  };
}

/** A driver that records starts and quits (the real one is N's). */
export function recordingDriver(): DriverHandle & { started: string[]; quits: number } {
  const started: string[] = [];
  const out = {
    started,
    quits: 0,
    start(runId: string) {
      started.push(runId);
    },
    abort: () => undefined,
    driving: () => [] as string[],
    quit() {
      out.quits += 1;
      return Promise.resolve();
    },
  };
  return out;
}

export function recoveryHarness(
  h: EngineHarness,
  options: {
    autoResume?: 'off' | 'safe';
    safeMode?: boolean;
    waits?: CallWaits;
    calls?: CallRunner;
  } = {},
) {
  const calls = fakeOpenCalls(h);
  const driver = recordingDriver();
  const cancelled: string[] = [];
  const reaped: string[] = [];
  let autoResume = options.autoResume ?? 'safe';
  const ran: string[] = [];
  const rehydration = createRehydration({
    ctx: h.ctx,
    transitions: h.core.transitions,
    waits: options.waits ?? { wait: () => new Promise(() => undefined) },
    calls: options.calls ?? {
      run: (call) => {
        ran.push(call.stepId);
        return Promise.resolve({ status: 'done', modelResult: 'ok', errorCode: null });
      },
    },
    driver,
  });
  h.core.attachDriver(rehydration);
  const boot = createBootRecovery({
    ctx: h.ctx,
    transitions: h.core.transitions,
    reaper: {
      reapOrphans(bootId) {
        reaped.push(bootId);
        return Promise.resolve({ reaped: [], skipped: [] });
      },
    },
    calls,
    requests: { takeLostRetries: () => [], cancelForRun: (runId) => void cancelled.push(runId) },
    rehydration,
    settings: { autoResume: () => autoResume },
    killSwitch: { isEngaged: () => h.ctx.killSwitch.isEngaged() },
    pass: () => void h.core.scheduler.pass(),
    safeMode: options.safeMode ?? false,
  });

  /** A run of the agent's DM put into `state` as a Core of `bootId` left it. */
  const runIn = (
    conversationId: string,
    state: RunState,
    extra: {
      bootId?: string;
      runtime?: string;
      interruptedAt?: number;
      recoveryCount?: number;
    } = {},
  ): string => {
    const { runId } = h.send(conversationId, 'go');
    h.db.write((tx) =>
      tx.conn
        .prepare(
          `update runs set status = ?, boot_id = ?, runtime = ?, started_at = 0,
             interrupted_at = ?, recovery_count = ? where id = ?`,
        )
        .run(
          state,
          extra.bootId ?? '1',
          extra.runtime ?? 'native',
          extra.interruptedAt ?? null,
          extra.recoveryCount ?? 0,
          runId,
        ),
    );
    return runId;
  };

  /** A tool step and its `tool_calls` row for `runId`. */
  const callIn = (runId: string, seed: CallSeed): string => {
    const stepId = h.ids.next('stp');
    h.db.write((tx) => {
      const run = tx.conn
        .prepare('select session_id, agent_id from runs where id = ?')
        .get(runId) as {
        session_id: string;
        agent_id: string;
      };
      const ord = tx.conn
        .prepare('select coalesce(max(ord), -1) + 1 from steps where run_id = ?')
        .pluck()
        .get(runId) as number;
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
           values (?, ?, ?, ?, 'tool', ?, 0)`,
        )
        .run(stepId, runId, run.session_id, ord, seed.status);
      tx.conn
        .prepare(
          `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, args_json,
             args_digest, classes, unknown_class, status, approval_id, view_kind, requested_at)
           values (?, ?, ?, ?, ?, '{"to":"x"}', ?, ?, ?, ?, ?, 'tool', 0)`,
        )
        .run(
          stepId,
          runId,
          run.session_id,
          run.agent_id,
          seed.toolName ?? 'fixture_tool',
          DIGEST,
          JSON.stringify(seed.classes ?? ['read']),
          seed.unknownClass ? 1 : 0,
          seed.status,
          seed.approvalId ?? null,
        );
    });
    return stepId;
  };

  /** A blocking `tool` approval of the call, in `state` (A's row, minimal). */
  const approvalFor = (
    runId: string,
    stepId: string,
    state: 'pending' | 'answered' | 'expired' = 'pending',
  ): string => {
    const id = h.ids.next('apr');
    h.db.write((tx) => {
      tx.conn
        .prepare(
          `insert into approvals (id, kind, blocking, run_id, step_id, reason_codes, details,
             options, state, requested_at, answer)
           values (?, 'tool', 1, ?, ?, '[]', '[]', '["allow-once","deny"]', ?, 0, ?)`,
        )
        .run(id, runId, stepId, state, state === 'answered' ? 'allow-once' : null);
      tx.conn.prepare('update tool_calls set approval_id = ? where step_id = ?').run(id, stepId);
    });
    return id;
  };

  return {
    boot,
    rehydration,
    approvalFor,
    calls,
    driver,
    cancelled,
    reaped,
    ran,
    runIn,
    callIn,
    setAutoResume(value: 'off' | 'safe') {
      autoResume = value;
    },
  };
}

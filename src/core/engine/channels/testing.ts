import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Id } from '@koda/contracts/ids';
import type { AvailabilityCtx, ToolCtx, ToolResult, WorkTools } from '../../tools';
import { appendMessage, nextOrd } from '../messages/append';
import { engineHarness, type HarnessDb } from '../runs/testing';
import { requireRun } from '../runs/rows';
import { DEFAULT_CHANNEL_LIMITS, type ChannelLimits, type ChannelsDeps } from './ports';
import type { WorkerRow } from './ports';

/**
 * Test-only harness for channels (not exported from `index.ts`): the engine harness with members,
 * a taint store, and runs that say and call what a model would.
 */

type WorkInput<N extends keyof WorkTools> = Parameters<NonNullable<WorkTools[N]>['execute']>[0];

type Level = 'clean' | 'exposed' | 'tainted';
const RANK: Record<Level, number> = { clean: 0, exposed: 1, tainted: 2 };

export function channelHarness(
  t: HarnessDb,
  options: {
    limits?: Partial<ChannelLimits>;
    globalLimit?: number;
    connectionLimit?: number;
    deps?: Partial<ChannelsDeps>;
  } = {},
) {
  const limits = { ...DEFAULT_CHANNEL_LIMITS, ...options.limits };
  const h = engineHarness(t, {
    globalLimit: options.globalLimit ?? 20,
    connectionLimit: options.connectionLimit ?? 20,
    channels: {
      limits: () => limits,
      wrap: (source, text) => `<untrusted source="${source}">${text}</untrusted>`,
      ...options.deps,
    },
  });
  const { core, ctx } = h;
  const levels = new Map<string, Level>();
  const raise = (id: string, level: Level) => {
    if (RANK[level] > RANK[levels.get(id) ?? 'clean']) levels.set(id, level);
  };
  ctx.taint.state = (id) => levels.get(id) ?? 'clean';
  ctx.taint.seed = (from, to) => raise(to, levels.get(from) ?? 'clean');
  ctx.taint.raise = (id, level) => raise(id, level);

  let calls = 0;
  const { tools } = core.channels;
  const callCtx = (runId: string, stepId: string, signal: AbortSignal): ToolCtx => {
    const run = requireRun(t.db, runId);
    const known = {
      runId,
      stepId,
      signal,
      agentId: run.agent_id,
      sessionId: run.session_id,
      conversationId: run.conversation_id,
      clock: t.clock,
    };
    return known as unknown as ToolCtx;
  };

  /** The rows the pipeline keeps for a call. */
  const storeCall = (runId: string, stepId: string, name: string, input: object) =>
    t.db.write((tx) => {
      const run = requireRun(tx, runId);
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
           select ?, ?, ?, coalesce(max(ord) + 1, 0), 'tool', 'running', 0 from steps where run_id = ?`,
        )
        .run(stepId, runId, run.session_id, runId);
      tx.conn
        .prepare(
          `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, args_json,
             args_digest, classes, status, view_kind, requested_at)
           values (?, ?, ?, ?, ?, ?, ?, '[]', 'running', 'block', ?)`,
        )
        .run(
          stepId,
          runId,
          run.session_id,
          run.agent_id,
          name,
          JSON.stringify(input),
          '0'.repeat(64),
          t.clock.now(),
        );
    });

  return {
    ...h,
    limits,
    levels,
    taint: raise,
    /** A channel whose first agent leads. */
    team(...agentIds: string[]): Id<'cnv'> {
      const [leadAgentId = ''] = agentIds;
      return core.channels.members.create({ title: 'Team', agentIds, leadAgentId }, 'local-desktop')
        .value.id;
    },
    pass: () => core.scheduler.pass(),
    /** A finished message of the run, as the runner writes it. */
    say(runId: string, text: string): string {
      return t.db.write((tx) => {
        const run = requireRun(tx, runId);
        const messageId = ctx.ids.next('msg');
        appendMessage(
          ctx.log,
          tx,
          run.session_id,
          {
            messageId,
            ord: nextOrd(tx, run.conversation_id),
            author: { kind: 'agent', agentId: run.agent_id as Id<'agt'> },
            blocks: text ? [{ type: 'text', markdown: text }] : [],
            runId,
          },
          `agent:${run.agent_id}`,
        );
        ctx.log.append(tx, run.session_id, {
          type: 'message.completed',
          principal: 'system',
          runId,
          messageId,
          payload: { messageId, status: 'complete' },
        });
        return messageId;
      });
    },
    end(runId: string, text?: string) {
      if (text !== undefined) this.say(runId, text);
      core.transitions.apply(runId, 'final', 'system');
      core.scheduler.pass();
    },
    fail(runId: string, errorCode: 'provider.server_error' | 'provider.auth_failed') {
      core.transitions.apply(runId, 'error', 'system', { errorCode });
      core.scheduler.pass();
    },
    async call<N extends keyof typeof tools>(
      name: N,
      runId: string,
      input: Partial<Record<keyof WorkInput<N>, unknown>>,
      extra: { stepId?: string; signal?: AbortSignal } = {},
    ): Promise<ToolResult> {
      const stepId = extra.stepId ?? `stp_${String((calls += 1))}`;
      const signal = extra.signal ?? new AbortController().signal;
      storeCall(runId, stepId, name, input);
      const settle = (status: 'done' | 'failed' | 'cancelled') =>
        t.db.write((tx) =>
          tx.conn.prepare('update tool_calls set status = ? where step_id = ?').run(status, stepId),
        );
      const execute = tools[name].execute as (i: unknown, c: ToolCtx) => Promise<ToolResult>;
      try {
        const result = await execute(input, callCtx(runId, stepId, signal));
        settle(result.isError ? 'failed' : 'done');
        return result;
      } catch (error) {
        settle(signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
    },
    available: (runId: string) => {
      const run = requireRun(t.db, runId);
      const at = {
        runId,
        agentId: run.agent_id,
        conversationId: run.conversation_id,
      } as unknown as AvailabilityCtx;
      return Object.entries(tools)
        .filter(([, tool]) => tool?.available?.(at))
        .map(([name]) => name)
        .sort();
    },
    workers: () => t.db.conn.prepare('select * from workers order by rowid').all() as WorkerRow[],
    worker: (workerId: string) =>
      t.db.conn.prepare('select * from workers where worker_id = ?').get(workerId) as WorkerRow,
    request: (id: string) =>
      t.db.conn.prepare('select * from channel_requests where id = ?').get(id) as Record<
        string,
        unknown
      >,
    runsOf: (conversationId: string) =>
      t.db.conn
        .prepare('select * from runs where conversation_id = ? order by rowid')
        .all(conversationId) as Record<string, unknown>[],
    messages: (conversationId: string) =>
      (
        t.db.conn
          .prepare(
            `select id, author_kind, author_agent_id, text, notice, blocks from messages
              where conversation_id = ? order by ord`,
          )
          .all(conversationId) as {
          id: string;
          author_kind: string;
          author_agent_id: string | null;
          text: string;
          notice: string | null;
          blocks: string;
        }[]
      ).map((m) => ({
        ...m,
        blocks: JSON.parse(m.blocks) as MessageBlockEntity[],
        notice: m.notice === null ? null : (JSON.parse(m.notice) as Record<string, unknown>),
      })),
    eventNames: (prefix: string) =>
      t.db.conn
        .prepare("select name from events where name like ? || '%' order by seq")
        .pluck()
        .all(prefix) as string[],
  };
}

export type ChannelHarness = ReturnType<typeof channelHarness>;

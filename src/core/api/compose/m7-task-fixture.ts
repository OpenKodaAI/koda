import type { Task, TaskEvent } from '@koda/contracts/entities/tasks';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { StartedRun } from '../../engine';
import { onTestFinished, vi } from 'vitest';
import type { WriteTx } from '../../db';
import * as work from '../../work/board';
import { teamDesktop, type ChannelDesktop } from './m7-channels-fixture';

/** A desktop with a team and a board. */

type Provider = Parameters<typeof teamDesktop>[0];
export interface RunRow {
  id: string;
  agent_id: string;
  conversation_id: string;
  session_id: string;
  status: string;
  hold_reason: string | null;
  trigger: string;
  purpose: string;
  initiating_principal: string;
  instruction_source: string;
  unattended: number;
  chain_depth: number;
  permission_mode: string;
  mode_cap: string | null;
}
export interface Origin {
  origin_source: string;
  origin_tainted: number;
  origin_mode_cap: string | null;
  chain_depth: number;
  routing_principal: string | null;
}
const SHOWN = `id, agent_id, conversation_id, session_id, status, hold_reason, trigger, purpose,
  initiating_principal, instruction_source, unattended, chain_depth, permission_mode`;

/** The model does not answer before the run is stopped. */
export const HELD = 86_400_000;
export const taskDesktop = (start: Provider) => () => taskBoard(teamDesktop(start));

export async function taskBoard(open: () => Promise<ChannelDesktop>) {
  let board: work.TaskBoard | undefined;
  const real = work.createTaskBoard;
  const spy = vi.spyOn(work, 'createTaskBoard').mockImplementation((deps) => {
    board = real(deps);
    return board;
  });
  onTestFinished(() => void spy.mockRestore());
  const d = await open();
  const { t } = d;
  const tsk = (id: string) => id as Task['id'];
  const run = (id: string) =>
    d.rows<RunRow>(`select ${SHOWN} from runs where id = ?`, id)[0] as RunRow;
  return Object.assign(d, {
    /** The board of the running Core, for what only the Core itself can cause. */
    board(): work.TaskBoard {
      if (!board) throw new Error('no board');
      return board;
    },
    write: <T>(change: (tx: WriteTx) => T) => d.runs.ctx.db.write(change),
    system: work.systemWriter(),
    state: (kind: Parameters<typeof work.firstOf>[1]) =>
      d.runs.ctx.db.write((tx) => work.firstOf(tx, kind)),
    async task(title: string, form: Partial<Parameters<typeof t.client.tasks.create>[0]> = {}) {
      return (await t.client.tasks.create({ title, ...form })).value;
    },
    get: (id: string) => t.client.tasks.get({ id: tsk(id) }),
    assign: async (id: string, agentId: string | 'lead' | null) =>
      (
        await t.client.tasks.update({
          id: tsk(id),
          patch: { assigneeAgentId: agentId as `agt_${string}` | 'lead' | null },
        })
      ).value,
    move: async (id: string, stateId: string) =>
      (await t.client.tasks.move({ id: tsk(id), stateId, beforeId: null })).value,
    comment: async (id: string, text: string, reopenAndStart?: boolean): Promise<TaskEvent> =>
      (
        await t.client.tasks.comment({
          id: tsk(id),
          text,
          ...(reopenAndStart === undefined ? {} : { reopenAndStart }),
        })
      ).value,
    start: async (id: string) => (await t.client.tasks.start({ id: tsk(id) })).value.runId,
    stop: (id: string) => t.client.tasks.stop({ id: tsk(id) }),
    run,
    /** Runs whose conversation belongs to the task, in the order they were made. */
    runsOf: (id: string) =>
      d.rows<RunRow>(`select ${SHOWN} from runs where task_id = ? order by rowid`, id),
    all: () => d.rows<RunRow>(`select ${SHOWN} from runs order by rowid`),
    linked: (id: string) =>
      d.rows<{ run_id: string; outcome: string | null; ended_at: number | null }>(
        'select run_id, outcome, ended_at from task_runs where task_id = ? order by rowid',
        id,
      ),
    origin: (id: string) =>
      d.rows<Origin>(
        `select origin_source, origin_tainted, origin_mode_cap, chain_depth, routing_principal
           from tasks where id = ?`,
        id,
      )[0] as Origin,
    taint: (runId: string) =>
      (t.db
        .prepare(
          `select state from session_taint where session_id =
             (select session_id from runs where id = ?)`,
        )
        .pluck()
        .get(runId) as string | undefined) ?? 'clean',
    codes: (id: string) =>
      d
        .rows<{ code: string }>(
          'select code from task_events where task_id = ? and code is not null order by rowid',
          id,
        )
        .map((row) => row.code),
    events: (name: string, id: string) =>
      d
        .rows<{ payload: string }>(
          'select payload from events where name = ? and entity_id = ? order by seq',
          name,
          id,
        )
        .map((row) => JSON.parse(row.payload) as Record<string, unknown>),
    /** Makes this agent the lead of the workspace. */
    lead: (id: string) => t.client.settings.set({ key: 'workspace.leadAgentId', value: id }),
    /** The task as an import would have left it. */
    imported(id: string) {
      t.db
        .prepare(
          `update tasks set source = 'github', external_ref = 'rep_x#1', external_key = '#1',
             external_url = 'https://example.invalid/1', origin_tainted = 1,
             origin_mode_cap = 'auto-edit' where id = ?`,
        )
        .run(id);
    },
    /** A run without a task, such as a message of the user or a turn of a routine. */
    async root(
      agentId: string,
      text: string,
      how: {
        tainted?: boolean;
        depth?: number;
        cap?: PermissionMode;
        source?: 'owner' | 'agent';
      } = {},
    ): Promise<string> {
      const { value } = await t.client.conversations.create({
        kind: 'dm',
        agentIds: [agentId as `agt_${string}`],
      });
      const started: StartedRun | { status: string } = d.runs.ctx.db.write((tx) =>
        d.runs.work.start(tx, {
          trigger: how.source === 'agent' ? 'automation' : 'user',
          purpose: 'chat',
          principal: 'local-desktop',
          unattended: how.source === 'agent',
          instructionSource: how.source ?? 'owner',
          modeCap: how.cap ? { mode: how.cap, from: 'origin' } : null,
          chainDepth: how.depth ?? 0,
          depth: 0,
          parentRunId: null,
          rootRunId: null,
          retryOfRunId: null,
          taskId: null,
          automationRunId: null,
          lenderRunId: null,
          agentId,
          conversationId: value.id,
          session: 'active',
          taint: how.tainted ? ['web'] : [],
          message: { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: text }] },
          idempotencyKey: `test:${text}`,
        }),
      );
      if (!('runId' in started)) throw new Error(started.status);
      return started.runId;
    },
    ended: (runId: string) =>
      d.until(() => ['completed', 'failed', 'cancelled'].includes(run(runId).status)),
    running: (runId: string) => d.until(() => run(runId).status === 'running'),
  });
}
export type TaskDesktop = Awaited<ReturnType<typeof taskBoard>>;

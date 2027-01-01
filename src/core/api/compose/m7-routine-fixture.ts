import { createHmac } from 'node:crypto';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { onTestFinished, vi } from 'vitest';
import * as work from '../../work/automations';
import { channelDesktop } from './m7-channels-fixture';
import { desktopFixture } from './m4-fixture';
import { device } from './m5-grants-fixture';
import { taskBoard } from './m7-task-fixture';

/** A desktop whose agents write and start their own routines. The person says yes to every ask. */

type Provider = Parameters<typeof desktopFixture>[0];
export const routineDesktop = (start: Provider) => (platform?: NodeJS.Platform) =>
  routineDesk(() =>
    channelDesktop(() =>
      desktopFixture(start, device, ['read', 'chat', 'manage'])(undefined, platform),
    ),
  );

export interface RoutineRow {
  id: string;
  agent_id: string;
  enabled: number;
  paused_reason: string | null;
  prompt: string;
  webhook_token: string | null;
  webhook_secret_ref: string | null;
  author_kind: string;
  author_run_id: string | null;
  origin_mode_cap: string | null;
  chain_depth: number;
  handoff_after: number;
  rev: number;
  next_run_at: number | null;
}
export interface OccurrenceRow {
  id: string;
  automation_id: string;
  cause: string;
  status: string;
  skip_reason: string | null;
  run_id: string | null;
  tainted: number;
  chain_depth: number;
}
export interface Call {
  tool_name: string;
  status: string;
  error_code: string | null;
  result_preview: string | null;
  decision_reason: string | null;
}

export const HOUR = 3_600_000;
export const hourly = { kind: 'schedule', cron: '0 * * * *', tz: 'UTC' } as const;

export async function routineDesk(open: Parameters<typeof taskBoard>[0]) {
  let automations: work.Automations | undefined;
  const real = work.createAutomations;
  const spy = vi.spyOn(work, 'createAutomations').mockImplementation((deps) => {
    automations = real(deps);
    return automations;
  });
  onTestFinished(() => void spy.mockRestore());
  const d = await taskBoard(open);
  const { t, rows } = d;

  /** Answers what is asked until `check` holds. */
  async function through(check: () => unknown, answer: 'allow-once' | 'deny' = 'allow-once') {
    for (;;) {
      await d.until(
        () => Boolean(check()) || rows("select id from approvals where state = 'pending'").length,
      );
      if (check()) return;
      for (const { id } of rows<{ id: string }>("select id from approvals where state = 'pending'"))
        await t.client.approvals.answer({ approvalId: id as `apr_${string}`, answer });
    }
  }
  const occurrences = (id: string) =>
    rows<OccurrenceRow>('select * from automation_runs where automation_id = ? order by rowid', id);

  return Object.assign(d, {
    device,
    /** The automations of the running Core, for a Core that stops in the middle of a call. */
    automations(): work.Automations {
      if (!automations) throw new Error('no automations');
      return automations;
    },
    phone: () => t.device(device),
    /** What a sender outside of Koda gets for a signed delivery. */
    async deliver(port: number, token: string, secret: string, body: string, delivery: string) {
      const at = String(Math.floor(t.clock.now() / 1000));
      const v1 = createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');
      // eslint-disable-next-line no-restricted-globals -- the test is the sender outside of Koda
      const answer = await fetch(`http://127.0.0.1:${port.toString()}/hooks/${token}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'koda-signature': `t=${at},v1=${v1}`,
          'koda-delivery': delivery,
        },
        body,
      });
      return answer.status;
    },
    through,
    occurrences,
    routine: (id: string) =>
      rows<RoutineRow>('select * from automations where id = ?', id)[0] as RoutineRow,
    routines: () => rows<RoutineRow>('select * from automations order by rowid'),
    callsOf: (runId: string) =>
      rows<Call>('select * from tool_calls where run_id = ? order by rowid', runId),
    /** A run of the agent that calls these tools, one after the other. */
    async acts(
      agentId: string,
      text: string,
      tools: readonly [name: string, args: object][],
      how: { tainted?: boolean; depth?: number; cap?: PermissionMode } = {},
    ): Promise<string> {
      await t.load([
        ...tools.map(([name, args]) => ({
          stream: [{ toolCall: { name, args } }],
          usage: { input: 1, output: 1 },
        })),
        // The last words of the run, and of what it started.
        ...['Done.', 'Request handled.'].map((text) => ({
          stream: [{ text }],
          usage: { input: 1, output: 1 },
        })),
      ]);
      const runId = await d.root(agentId, text, how);
      await through(() => ['completed', 'failed', 'cancelled'].includes(d.run(runId).status));
      return runId;
    },
    /** Waits for the run of the routine at `index` to end and returns it. */
    async ran(id: string, index = 0): Promise<OccurrenceRow> {
      await through(() => {
        const row = occurrences(id)[index];
        return row && !['queued', 'prechecking', 'running'].includes(row.status);
      });
      return occurrences(id)[index] as OccurrenceRow;
    },
    /** To the start of the next hour, when an hourly routine is due. */
    nextHour() {
      t.clock.advance(HOUR - (t.clock.now() % HOUR));
    },
  });
}
export type RoutineDesk = Awaited<ReturnType<typeof routineDesk>>;

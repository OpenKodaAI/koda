import { expect, onTestFinished, vi } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import * as engine from '../../engine';
import { desktopFixture, POLL, turn, type Desktop } from './m4-fixture';
import { device } from './m5-grants-fixture';

/** A desktop with a team over the scripted model. */

type Provider = Parameters<typeof desktopFixture>[0];
export const teamDesktop = (start: Provider) => () => channelDesktop(desktopFixture(start, device));

export interface WorkerFacts {
  run_id: string;
  worker_id: string;
  worker_conversation_id: string | null;
  session_id: string;
  request_id: string | null;
  parent_run_id: string | null;
  root_run_id: string;
  agent_id: string | null;
  name: string;
  origin: string;
  state: string;
  summary: string | null;
  block_message_id: string | null;
  block_index: number | null;
  synthesize: number;
}

export async function channelDesktop(open: () => Promise<Desktop>) {
  let runs: engine.EngineRuns | undefined;
  const real = engine.createEngineRuns;
  const spy = vi.spyOn(engine, 'createEngineRuns').mockImplementation((deps) => {
    runs = real(deps);
    return runs;
  });
  onTestFinished(() => void spy.mockRestore());
  const t = await open();
  // The scripted model speaks for the agents. Only the tests of who answers ask it that too.
  const listens = (value: boolean) =>
    t.client.settings.set({ key: 'channels.everyoneListens', value });
  await listens(false);

  async function agent(
    name: string,
    mode: PermissionMode = 'auto-edit',
    form: Partial<Parameters<typeof tableForm>[1]> = {},
  ): Promise<string> {
    const { value } = await t.client.agents.create({
      form: tableForm(t.model.providerId, {
        name,
        modelId: t.model.modelId,
        permissions: {
          mode,
          canSendMessages: false,
          canSpendMoney: false,
          canDeleteFiles: false,
          canPublish: false,
          audience: 'only-me',
        },
        ...form,
      }),
    });
    return value.id;
  }

  const rows = <T>(sql: string, ...args: unknown[]) => t.db.prepare(sql).all(...args) as T[];

  return {
    t,
    agent,
    listens,
    rows,
    get runs(): engine.EngineRuns {
      if (!runs) throw new Error('no engine');
      return runs;
    },
    async channel(agentIds: string[]): Promise<string> {
      const { value } = await t.client.channels.create({
        title: 'Harbour',
        agentIds: agentIds as `agt_${string}`[],
        leadAgentId: agentIds[0] as `agt_${string}`,
      });
      return value.id;
    },
    async send(conversationId: string, text: string) {
      const { value } = await t.client.sessions.send({
        conversationId: conversationId as `cnv_${string}`,
        text,
        uploadIds: [],
        delivery: 'queue',
      });
      return value;
    },
    workers: () => rows<WorkerFacts>('select * from workers order by rowid'),
    /** Every run ended, and nothing more is due. */
    async settled(): Promise<void> {
      await expect
        .poll(() => {
          t.clock.advance(5_000);
          return rows(
            `select id, status, hold_reason, error_code from runs
              where status not in ('completed', 'failed', 'cancelled', 'interrupted')`,
          );
        }, POLL)
        .toEqual([]);
    },
    async until(check: () => unknown): Promise<void> {
      await expect
        .poll(() => {
          t.clock.advance(100);
          return check();
        }, POLL)
        .toBeTruthy();
    },
    prompts: async () => (await t.calls()).map((c) => JSON.stringify(c['prompt'])),
  };
}

export type ChannelDesktop = Awaited<ReturnType<typeof channelDesktop>>;

/** The model's turn for the run whose last user text has `text`. */
export const says = (text: string, answer: string) => ({
  when: { lastUserIncludes: text },
  ...turn([{ text: answer }]),
});
export const calls = (text: string, name: string, args: object) => ({
  when: { lastUserIncludes: text },
  ...turn([{ toolCall: { name, args } }]),
});
/** The turn after a tool result. */
export const after = (tool: string, answer: string) => ({
  when: { toolResultFor: tool },
  ...turn([{ text: answer }]),
});

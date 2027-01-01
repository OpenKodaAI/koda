import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { WorkRunStart } from '../../engine';
import { connectSubscription, noLauncher } from './m6-codex-client-fixture';
import { channelDesktop } from './m7-channels-fixture';

/** Work for an agent on a command-line runtime whose run opens the session (L06 §5.3 rule 9). */

async function setup() {
  let codex: Awaited<ReturnType<typeof connectSubscription>> | undefined;
  const d = await channelDesktop(async () => {
    codex = await connectSubscription('codex', () => startFakeProviderServer([...defaultRoutes]));
    return codex.app;
  });
  if (!codex) throw new Error('no Codex');
  const { flag } = codex;
  const agent = d.rows<{ id: string; provider_id: string }>(
    "select a.id, a.provider_id from agents a join models m on m.id = a.model_id where m.slug = 'codex-fixture'",
  )[0];
  if (!agent) throw new Error('no Codex agent');
  const moss = agent.id;
  const { db } = d.runs.ctx;
  return {
    d,
    moss,
    flag,
    write: (sql: string, ...args: unknown[]) => db.write((tx) => tx.conn.prepare(sql).run(...args)),
    start: (conversationId: string, extra: Partial<WorkRunStart> = {}) =>
      db.write((tx) =>
        d.runs.work.start(tx, {
          trigger: 'task',
          purpose: 'chat',
          principal: 'system',
          unattended: false,
          instructionSource: 'owner',
          modeCap: null,
          chainDepth: 0,
          depth: 0,
          parentRunId: null,
          rootRunId: null,
          retryOfRunId: null,
          taskId: null,
          automationRunId: null,
          lenderRunId: null,
          agentId: moss,
          conversationId,
          session: 'active',
          taint: [],
          message: { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: 'Row' }] },
          idempotencyKey: null,
          ...extra,
        }),
      ),
  };
}

it.skipIf(noLauncher)(
  'R4190: a CLI agent that leads or takes part starts work in a session of its own',
  async () => {
    const { d, moss, start } = await setup();
    const ada = await d.agent('Ada');
    for (const team of [await d.channel([moss, ada]), await d.channel([ada, moss])]) {
      const result = start(team);
      if (result.status !== 'queued') throw new Error(result.status);
      d.runs.scheduler.pass();
      await d.t.waitForRun(result.runId);
      expect(d.rows('select runtime from runs where id = ?', result.runId)).toEqual([
        { runtime: 'codex' },
      ]);
      // The next one asks for an empty session while this one has work.
      const next = start(team);
      expect(next.status).toBe('queued');
      expect(start(team, { session: 'fresh' })).toMatchObject({
        status: 'refused',
        code: 'conversation.busy',
      });
      await d.settled();
      expect(start(team, { session: 'fresh' }).status).toBe('queued');
      await d.settled();
    }
  },
);

it.skipIf(noLauncher)(
  'R4190: every other condition of the runtime still refuses, and nothing is written',
  async () => {
    const { d, moss, start, flag, write } = await setup();
    const ada = await d.agent('Ada');
    const own = await d.channel([moss, ada]);
    const foreign = await d.channel([ada]);
    const count = () =>
      d.rows('select (select count(*) from runs) r, (select count(*) from sessions) s');
    const before = count();
    const refused = (conversationId: string, code: string, extra: Partial<WorkRunStart> = {}) => {
      expect(start(conversationId, extra)).toMatchObject({ status: 'refused', code });
      expect(count()).toEqual(before);
    };
    refused(foreign, 'runtime.blocked_by_policy');
    write('update conversations set deleted_at = 1 where id = ?', own);
    refused(own, 'conversation.not_found');
    write('update conversations set deleted_at = null where id = ?', own);
    write("update provider_credentials set status = 'signed-out' where kind = 'cli'");
    // The agent directory offers no model of a login that is signed out.
    refused(own, 'agent.no_model', { unattended: true });
    write("update provider_credentials set status = 'ok' where kind = 'cli'");
    await flag(false);
    refused(own, 'runtime.disclosure_required');
    await flag(true);
    expect(start(own).status).toBe('queued');
    await d.settled();
  },
);

it.skipIf(noLauncher)(
  'L18 AC 81, R4307: the first outside delivery opens its thread, and the stored one decides after',
  async () => {
    const { d, moss, write } = await setup();
    const { rev } = await d.t.client.agents.get({ id: moss as `agt_${string}` });
    await d.t.client.agents.update({
      id: moss as `agt_${string}`,
      rev,
      patch: {
        permissions: { audience: 'anyone' },
        externalRuntimeAcks: [
          {
            runtime: 'codex',
            targetKey: 'local',
            rows: [
              { key: 'scope', letter: 'N' },
              { key: 'denylist', letter: 'N' },
            ],
          },
        ],
      },
    });
    const accountId = d.runs.ctx.ids.next('acc');
    write(
      `insert into integration_accounts (id, integration_id, external_id, name, handle, auth_method,
       connected_at) values (?, 'telegram', 'bot', 'Bot', 'bot', 'token', 0)`,
      accountId,
    );
    write(
      'insert into integration_account_agents (account_id, agent_id) values (?, ?)',
      accountId,
      moss,
    );
    const deliver = (senderId: string, deliveryId: string) =>
      d.runs.external.deliver(
        {
          kind: 'bridge',
          accountId,
          chatId: senderId,
          senderId,
          senderName: 'Bob',
          group: false,
          deliveryId,
          text: 'Boats?',
        },
        { resolve: () => ({ agentId: moss, allowed: true, owner: false }) },
      );
    const traces = () => readFileSync(join(d.t.home, 'trace'), 'utf8').split('\n').length;
    const before = traces();

    const first = deliver('one', 'd1');
    if (first.status !== 'queued') throw new Error(first.status);
    // The person puts the agent away between the start and the lease.
    write("update agents set state = 'archived' where id = ?", moss);
    d.runs.scheduler.pass();
    const statusOf = (id: string) =>
      d.rows<{ status: string }>('select status from runs where id = ?', id)[0]?.status;
    await d.until(() => statusOf(first.runId) === 'held');
    expect(d.rows('select hold_reason, error_code from runs where id = ?', first.runId)).toEqual([
      { hold_reason: 'runtime-unavailable', error_code: 'runtime.blocked_by_policy' },
    ]);
    expect(traces()).toBe(before);
    expect(deliver('two', 'd2')).toEqual({ status: 'dropped', reason: 'agent-archived' });
    write("update agents set state = 'active' where id = ?", moss);

    const second = deliver('three', 'd3');
    if (second.status !== 'queued') throw new Error(second.status);
    d.runs.scheduler.pass();
    await d.t.waitForRun(second.runId);
    expect(d.rows('select runtime, status from runs where id = ?', second.runId)).toEqual([
      { runtime: 'codex', status: 'completed' },
    ]);
    // The person deleted the conversation, not the chat: what comes next opens a new one.
    write('update conversations set deleted_at = 1 where id = ?', second.conversationId);
    const third = deliver('three', 'd4');
    if (third.status !== 'queued') throw new Error(third.status);
    expect(third.conversationId).not.toBe(second.conversationId);
    d.runs.scheduler.pass();
    await d.t.waitForRun(third.runId);
    expect(d.rows('select runtime, status from runs where id = ?', third.runId)).toEqual([
      { runtime: 'codex', status: 'completed' },
    ]);
  },
);

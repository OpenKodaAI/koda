import { describe, expect, it } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';

/** L09 §5.1, AC 86 (ADR 0208): what a person allows an agent in one chat above its own mode. */

const PHONE = 'device:dev_phone' as const;
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), PHONE, [
  'read',
  'chat',
  'manage',
]);

async function opened(name = 'Ada') {
  const t = await desktop();
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  const { agent, conversationId } = await t.chat(name);
  await said(t, conversationId);
  return { t, agent, conversationId };
}
/** One message, so that the chat has a session and something to copy. */
async function said(t: Desktop, conversationId: string) {
  await t.load([turn([{ text: 'Hello.' }])]);
  const sent = await t.client.sessions.send({
    conversationId,
    text: 'Hi',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(sent.value.runId);
}
const choose = (t: Desktop, id: string, permissionMode: PermissionMode | null) =>
  t.client.conversations.update({ id, permissionMode });
async function modeIn(t: Desktop, id: string) {
  const [agentId, sessionId] = t.db
    .prepare('select lead_agent_id, active_session_id from conversations where id = ?')
    .raw()
    .get(id) as [string, string];
  const { mode } = await t.client.guardrails.enforcement({ agentId, sessionId });
  return mode;
}
const grants = (t: Desktop) =>
  t.db.prepare('select mode, own_mode as own from chat_mode_grants order by id').all();

describe('L09 AC 86: a mode chosen in a chat', { timeout: 120_000 }, () => {
  it('holds in that chat alone, and after a restart', async () => {
    const { t, agent, conversationId } = await opened();
    const second = (
      await t.client.conversations.create({ kind: 'session', agentIds: [agent.id], title: 'Two' })
    ).value.id;
    await said(t, second);
    await choose(t, conversationId, 'full-access');
    const full = { chosen: 'full-access', effective: 'full-access', caps: [] };
    expect(await modeIn(t, conversationId)).toEqual(full);
    expect(await modeIn(t, second)).toEqual({ chosen: 'ask', effective: 'ask', caps: [] });
    await t.restart();
    expect(await modeIn(t, conversationId)).toEqual(full);
    expect((await t.client.guardrails.state({})).integrity).toMatchObject({
      reviewPending: false,
      resets: [],
    });
  });

  it('ends with a lower mode, a reset and a lower mode of the agent afterwards', async () => {
    const { t, agent, conversationId } = await opened();
    await choose(t, conversationId, 'full-access');
    await choose(t, conversationId, 'auto-edit');
    expect(await modeIn(t, conversationId)).toMatchObject({ effective: 'auto-edit' });
    await choose(t, conversationId, null);
    expect(grants(t)).toEqual([]);
    expect(await modeIn(t, conversationId)).toMatchObject({ effective: 'ask' });

    await choose(t, conversationId, 'full-access');
    const { rev } = await t.client.agents.get({ id: agent.id });
    const patch = { permissions: { mode: 'plan' as const } };
    await t.client.agents.update({ id: agent.id, rev, patch });
    expect(await modeIn(t, conversationId)).toEqual({
      chosen: 'full-access',
      effective: 'plan',
      caps: ['agent_verified'],
    });
    // Chosen again, it is the latest word of the person again.
    await choose(t, conversationId, 'full-access');
    expect(await modeIn(t, conversationId)).toMatchObject({ effective: 'full-access' });
  });

  it('is not raised by a device, a locked vault or a changed database', async () => {
    const { t, conversationId } = await opened();
    const raise = { id: conversationId, permissionMode: 'full-access' as const };
    await expect(t.device(PHONE).conversations.update(raise)).rejects.toMatchObject({
      code: 'rpc.forbidden',
    });
    await t.restart(false, { locked: true });
    await expect(t.client.conversations.update(raise)).rejects.toMatchObject({
      code: 'vault.locked',
    });
    expect(await modeIn(t, conversationId)).toMatchObject({ effective: 'ask' });
    await t.unlock();

    const put = 'update conversations set permission_mode = ? where id = ?';
    t.db.prepare(put).run('full-access', conversationId);
    const capped = { chosen: 'full-access', effective: 'ask', caps: ['agent_verified'] };
    expect(await modeIn(t, conversationId)).toEqual(capped);
    // The phone repeats the mode that it sees. That signs nothing.
    await t.device(PHONE).conversations.update(raise);
    expect(grants(t)).toEqual([]);
    expect(await modeIn(t, conversationId)).toEqual(capped);
    // The person at the computer does the same, and it is a choice.
    await choose(t, conversationId, 'full-access');
    expect(await modeIn(t, conversationId)).toMatchObject({ effective: 'full-access' });
    // A row that somebody changed allows nothing, and the next start reports it.
    await choose(t, conversationId, 'auto-edit');
    t.db.prepare("update chat_mode_grants set mode = 'full-access'").run();
    t.db.prepare(put).run('full-access', conversationId);
    expect(await modeIn(t, conversationId)).toMatchObject({ effective: 'ask' });
  });

  it('holds for each agent of a channel that has a lower mode itself', async () => {
    const t = await desktop();
    const ada = (await t.chat('Ada')).agent.id;
    const bo = (await t.chat('Bo', 'auto-edit')).agent.id;
    const agentIds = [ada, bo];
    const form = { title: 'Team', agentIds, leadAgentId: ada };
    const { id } = (await t.client.channels.create(form)).value;
    await choose(t, id, 'auto-edit');
    expect(grants(t)).toEqual([{ mode: 'auto-edit', own: 'ask' }]);
    await choose(t, id, 'full-access');
    const rows = [
      { mode: 'full-access', own: 'ask' },
      { mode: 'full-access', own: 'auto-edit' },
    ];
    expect(grants(t)).toHaveLength(2);
    expect(grants(t)).toEqual(expect.arrayContaining(rows));
    await choose(t, id, 'ask');
    expect(grants(t)).toEqual([]);
  });

  it('stays with a copy of the chat, and goes with the agent', async () => {
    const { t, agent, conversationId } = await opened();
    await choose(t, conversationId, 'full-access');
    const last = t.db
      .prepare('select id from messages where conversation_id = ? order by rowid desc limit 1')
      .pluck()
      .get(conversationId) as string;
    const copy = (await t.client.conversations.fork({ fromMessageId: last })).value;
    expect(copy.permissionMode).toBe('full-access');
    expect(await modeIn(t, copy.id)).toMatchObject({ effective: 'full-access' });
    expect(grants(t)).toHaveLength(2);
    await t.client.agents.delete({ id: agent.id, confirmName: agent.name });
    await expect.poll(() => grants(t), { timeout: 30_000 }).toEqual([]);
  });
});

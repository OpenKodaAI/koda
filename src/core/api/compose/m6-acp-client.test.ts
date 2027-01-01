import { realpathSync } from 'node:fs';
import { loginCommands } from '../../../../test/fixtures/m6-acp-terminal';
import { expect, it, vi } from 'vitest';
import * as workspace from '../../workspace';
import { silentWindowsSampler } from '../../../../test/fixtures/m6-port-sampler';
import { POLL, type Desktop } from './m4-fixture';
import {
  acpDesktop,
  closeSession,
  connect,
  register,
  refused,
  retired,
  twoTurns,
} from './m6-acp-client-fixture';

// The contract has no edit action. Simulate storage drift on this disposable definition.
function changeLaunch(app: Desktop, id: string, args: string[]) {
  expect(
    app.db.prepare('update acp_agents set args_json=? where id=?').run(JSON.stringify(args), id)
      .changes,
  ).toBe(1);
}

it('L05 AC 17, L05 AC 19, L05 AC 35: only the reviewed ACP command receives both turns and a changed revision cannot reuse its session', async () => {
  const app = await acpDesktop();
  const { child, kind, review, connectionId } = await register(app, 'Amber');
  const chat = await connect(app, child, kind, connectionId);
  expect(await app.client.providers.subscriptionOptions({})).toContainEqual(
    expect.objectContaining({ brand: 'xai', runtime: 'acp', flagEnabled: false, signedIn: false }),
  );
  const pid = await twoTurns(chat);
  changeLaunch(app, review.id, [...child.args, 'changed']);
  const { runtimes } = app.client;
  const changed = (await runtimes.list({})).find((r) => r.kind === kind)?.acpAgent;
  expect(changed?.trusted).toBe(false);
  expect(changed?.reviewHash).not.toBe(review.reviewHash);
  await expect(runtimes.trustAcpAgent(review)).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  await refused(chat, 'runtime.blocked_by_policy');
  await closeSession(chat, pid);
});

it('R3921: switching models on one ACP login transfers history to a fresh process', async () => {
  const app = await acpDesktop();
  const { child, kind, connectionId } = await register(app, 'Amber', { mode: 'switch-model' });
  const chat = await connect(app, child, kind, connectionId);
  const pid = await twoTurns(chat);
  const { client, db } = app;
  const model = (await client.providers.models({ connectionId })).find((m) => m.slug === 'first');
  if (!model) throw new Error('Missing alternate model');
  if (!model.enabled) await client.providers.setModelEnabled({ modelId: model.id, enabled: true });
  const switched = await client.conversations.switchModel({
    id: chat.conversationId,
    modelId: model.id,
    providerConnectionId: connectionId,
  });
  expect(switched.value.handoff).toBe(true);
  await retired(chat, pid);
  const { runId } = (await chat.send('after-switch')).value;
  await app.waitForRun(runId);
  expect(
    db
      .prepare(
        `
      select s.seed,s.predecessor_session_id,r.model_id,u.credential_id,u.model_slug
      from runs r join sessions s on s.id=r.session_id join usage_events u on u.run_id=r.id
      where r.id=?`,
      )
      .all(runId),
  ).toEqual([
    {
      seed: 'handoff',
      predecessor_session_id: chat.target.sessionId,
      model_id: model.id,
      credential_id: chat.credentialId,
      model_slug: 'first',
    },
  ]);
  expect(child.lines().slice(-2)).toEqual([
    'first with history',
    expect.stringMatching(/^prompt after-switch [0-9]+$/),
  ]);
  expect(await app.calls()).toEqual([]);
});

it('L07 §5.13: the program that starts after a rewind is told what was said before', async () => {
  const app = await acpDesktop();
  const { child, kind, connectionId } = await register(app, 'Amber');
  const chat = await connect(app, child, kind, connectionId);
  const pid = await twoTurns(chat);
  const { conversationId } = chat;
  const second = app.db
    .prepare(
      `select id from messages where conversation_id=? and author_kind='user' order by ord desc`,
    )
    .pluck()
    .get(conversationId) as `msg_${string}`;
  await app.client.sessions.rewind({ conversationId, toMessageId: second, files: 'keep' });
  await retired(chat, pid);
  const { runId } = (await chat.send('after-rewind')).value;
  await app.waitForRun(runId);
  expect(child.lines().slice(-2)).toEqual([
    'rewound with history',
    expect.stringMatching(/^prompt after-rewind [0-9]+$/),
  ]);
});

it('L05 §6 R4061: narrowing the permission mode transfers history to a fresh process', async () => {
  const app = await acpDesktop();
  const { child, kind, connectionId } = await register(app, 'Amber');
  const chat = await connect(app, child, kind, connectionId);
  const pid = await twoTurns(chat);
  await app.client.conversations.update({ id: chat.conversationId, permissionMode: 'plan' });
  const { runId } = (await chat.send('after-mode')).value;
  await app.waitForRun(runId);
  expect(
    app.db
      .prepare(
        `select s.seed,s.predecessor_session_id,r.permission_mode from runs r
        join sessions s on s.id=r.session_id where r.id=?`,
      )
      .get(runId),
  ).toEqual({
    seed: 'handoff',
    predecessor_session_id: chat.target.sessionId,
    permission_mode: 'plan',
  });
  const next = Number(child.lines().at(-1)?.split(' ').at(-1));
  expect(child.lines().slice(-5)).toEqual([
    'initialize ' + chat.credentialId,
    'session koda',
    'selected',
    'selected with history',
    'prompt after-mode ' + next,
  ]);
  expect(next).not.toBe(pid);
  await retired(chat, pid);
});

it.each(['terminal', 'override', 'invalid-args', 'unsupported', 'personal'])(
  'L05 AC 5, L05 AC 12: a signed-out ACP peer offering %s never receives authentication over the pipes',
  async (mode) => {
    const app = await acpDesktop();
    const { kind, child } = await register(app, 'Amber', { mode });
    const { runtimes } = app.client;
    const { value: login } = await runtimes.addLogin({ runtime: kind, isolated: true });
    const entry = (await runtimes.list({})).find((row) => row.kind === kind);
    const init = 'initialize ' + login.credentialId;
    if (mode === 'personal') {
      expect(entry?.loginAvailable).not.toBe(true);
      await expect(runtimes.probe(login)).rejects.toMatchObject({
        code: 'runtime.blocked_by_policy',
      });
      expect(child.lines()).toEqual([init, init]);
    } else {
      expect(entry).toMatchObject({
        credentials: [{ id: login.credentialId, status: 'signed-out' }],
        loginAvailable: mode === 'terminal',
      });
      expect(child.lines()).toEqual([init, 'probe']);
    }
    const launches = loginCommands(app.clock);
    if (mode === 'terminal') {
      await runtimes.signIn(login);
      expect(launches).toEqual([[realpathSync(process.execPath), ...child.args, 'auth', 'login']]);
      await expect.poll(child.lines, POLL).toEqual([init, 'probe', init, 'probe', init, 'probe']);
    } else {
      await expect(runtimes.signIn(login)).rejects.toMatchObject({
        code: 'runtime.blocked_by_policy',
      });
      expect(launches).toEqual([]);
      expect(child.lines()).toEqual(
        mode === 'personal' ? [init, init, init] : [init, 'probe', init, 'probe'],
      );
    }
    await expect
      .poll(
        () =>
          app.db
            .prepare("select id from processes where owner='runtime' and ended_at is null")
            .all(),
        POLL,
      )
      .toEqual([]);
    expect(await app.calls()).toEqual([]);
  },
);

it('L05 AC 12, L20 AC 18: an instant sign-in exit retires a silent Windows port sampler', async () => {
  const local = workspace.createLocalWorkspace;
  const { withSampler, children } = silentWindowsSampler();
  const build = vi
    .spyOn(workspace, 'createLocalWorkspace')
    .mockImplementation((opts) =>
      local(opts.terminalHelperDirectory && opts.spawner ? withSampler(opts) : opts),
    );
  try {
    const app = await acpDesktop();
    const { kind, child } = await register(app, 'Amber', { mode: 'terminal' });
    const { runtimes } = app.client;
    const { value: login } = await runtimes.addLogin({ runtime: kind, isolated: true });
    await runtimes.signIn(login);
    await expect.poll(child.lines, POLL).toHaveLength(6);
    expect(loginCommands(app.clock)).toHaveLength(1);
    expect(children).toHaveLength(1);
    expect(children[0]?.request.command).toMatch(/powershell\.exe$/i);
    expect(children[0]?.signals).toEqual(['SIGKILL']);
  } finally {
    for (const proc of children) proc.exit(0);
    build.mockRestore();
  }
});

async function approve(chat: Awaited<ReturnType<typeof connect>>, beforeAnswer?: () => void) {
  const { app, send, target } = chat;
  const runId = (await send('permission')).value.runId;
  await app.waitForRun(runId, 'waiting_approval');
  const { items } = await app.client.approvals.list({ state: 'pending' });
  expect(items).toMatchObject([{ ...target, runId, classes: ['execute'] }]);
  const approval = items[0];
  if (!approval) throw new Error('Missing approval');
  beforeAnswer?.();
  await app.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
  return { runId, stepId: approval.stepId };
}

async function pair() {
  const app = await acpDesktop();
  const amber = await register(app, 'Amber');
  const indigo = await register(app, 'Indigo', { alreadyEnabled: true });
  await expect(
    app.client.runtimes.trustAcpAgent({
      ...amber.review,
      reviewHash: indigo.review.reviewHash,
    }),
  ).rejects.toMatchObject({ code: 'runtime.ack_stale' });
  const left = await connect(app, amber.child, amber.kind, amber.connectionId);
  const right = await connect(app, indigo.child, indigo.kind, indigo.connectionId);
  const status = (stepId: string | null) =>
    app.db.prepare('select status from tool_calls where step_id=?').pluck().get(stepId);
  return { app, amber, indigo, left, right, status };
}

it('L05 AC 17, L05 AC 27, L09 §5.10: a foreign session cannot borrow another agent’s approval', async () => {
  const { app, amber, indigo, left, right, status } = await pair();
  const { client } = app;
  const mixed = { sessionId: left.target.sessionId, agentId: right.target.agentId };
  await expect(client.runtimes.capabilities(mixed)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await expect(client.guardrails.enforcement(mixed)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await twoTurns(left);
  const rightPid = await twoTurns(right);
  const foreign = (await left.send('foreign')).value.runId;
  await app.waitForRun(foreign);
  expect(amber.child.lines().at(-1)).toBe('permission cancelled');
  expect((await client.approvals.list({ state: 'pending' })).items).toEqual([]);
  const approved = await approve(right);
  await app.waitForRun(approved.runId);
  expect(indigo.child.lines().at(-1)).toBe('permission once');
  expect(status(approved.stepId)).toBe('done');
  await closeSession(right, rightPid);
});

it('L05 AC 17, L05 AC 27, L09 §5.10: a changed launch revokes its pending approval and leaves the other agent running', async () => {
  const { app, amber, indigo, left, right, status } = await pair();
  const leftPid = await twoTurns(left);
  const rightPid = await twoTurns(right);
  const before = indigo.child.lines();
  const stale = await approve(left, () => changeLaunch(app, amber.review.id, indigo.child.args));
  await expect.poll(() => amber.child.lines().at(-1), POLL).toBe('permission deny');
  await app.waitForRun(stale.runId, 'failed');
  expect(status(stale.stepId)).toBe('denied');
  await retired(left, leftPid);
  expect(app.db.prepare('select error_code from runs where id=?').pluck().get(stale.runId)).toBe(
    'guardrail.scope_race',
  );
  await refused(left, 'runtime.blocked_by_policy');
  expect(indigo.child.lines()).toEqual(before);
  await closeSession(right, rightPid);

  // The changed revision also revokes the live file scan. Only recovery can reconcile it.
  const pending = () =>
    app.db.prepare('select run_id from sandbox_commands where scan_complete=0').pluck().all();
  expect(pending()).toEqual([stale.runId]);
  await app.restart(false, { locked: true });
  await app.unlock();
  await expect.poll(pending, POLL).toEqual([]);
  expect(indigo.child.lines()).toEqual(before);
});

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import type { Id } from '@koda/contracts/ids';
import type { CliRequest } from '../../engine';
import { acpDesktop, connect, register } from './m6-acp-client-fixture';
import { connectSubscription } from './m6-codex-client-fixture';
import { skillForm } from './m6-runtime-files-fixture';
import * as access from './m6-runtime-access';
import * as leases from './m6-runtime-lease';
import * as fileModule from './m6-runtime-files';
import type { Desktop } from './m4-fixture';

async function acp(app: Desktop, name: 'Amber' | 'Indigo', alreadyEnabled = false) {
  const { child, kind, connectionId } = await register(app, name, { alreadyEnabled });
  const { target } = await connect(app, child, kind, connectionId);
  return { app, sessionId: target.sessionId };
}

type Owner = Pick<CliRequest, 'modelId' | 'connectionId' | 'conversationId'> & {
  agentId: Id<'agt'>;
};

// Observe the production ports without substituting file, login or membership checks.
async function channel(kind: 'codex' | 'acp') {
  const auth = vi.spyOn(access, 'runtimeAccess');
  const reservations = vi.spyOn(leases, 'runtimeLeases');
  const fileService = vi.spyOn(fileModule, 'buildRuntimeFiles');
  onTestFinished(() => {
    auth.mockRestore();
    reservations.mockRestore();
    fileService.mockRestore();
  });
  const { app, sessionId } =
    kind === 'codex'
      ? await connectSubscription('codex', () => startFakeProviderServer([...defaultRoutes]))
      : await acp(await acpDesktop(), 'Amber');
  const member = await acp(app, 'Indigo', kind === 'acp');
  const grants = auth.mock.results[0],
    pool = reservations.mock.results[0],
    system = fileService.mock.results[0];
  const composition = fileService.mock.calls[0];
  if (
    grants?.type !== 'return' ||
    pool?.type !== 'return' ||
    system?.type !== 'return' ||
    !composition
  )
    throw new Error('Missing runtime composition');
  const [kernel, { m3 }] = composition;
  const { ids } = kernel;
  const { authorize } = grants.value;
  const { lease: reserve } = pool.value;
  const { db, client } = app;
  const owner = db.prepare<[string], Owner>(`
    select c.id conversationId,a.id agentId,a.provider_id connectionId,a.model_id modelId
    from conversations c join agents a on a.id=c.lead_agent_id where c.active_session_id=?`);
  const lead = owner.get(sessionId)!,
    other = owner.get(member.sessionId)!;
  const { conversationId } = lead;
  const files = system.value;
  const membership = db.prepare(
    "insert into conversation_members values(?,?,?,0,'created','system',?)",
  );
  db.prepare("update conversations set kind='channel' where id=?").run(conversationId);
  membership.run(conversationId, lead.agentId, 'lead', 0);
  membership.run(conversationId, other.agentId, 'member', 1);

  async function participant(owner: Owner, name: string, ord: number) {
    const { agentId, modelId, connectionId } = owner;
    const input: CliRequest = {
      sessionId,
      conversationId,
      agentId,
      modelId,
      connectionId,
      mode: 'ask',
      unattended: false,
      device: false,
      tainted: false,
      external: false,
    };
    const target = authorize(input);
    const signal = new AbortController().signal;
    const runId = ids.next('run');
    const probe = { agentId, sessionId, runtime: target.runtime };
    const lease = () => reserve({ ...input, target, signal, runId });
    await client.skills.create({
      form: { ...skillForm, name, scope: 'agent', agentId },
    });
    db.prepare(
      `insert into runs(id,session_id,conversation_id,agent_id,trigger,initiating_principal,
      queue_ord,runtime,model_id,provider_connection_id,effort,permission_mode,root_run_id,queued_at,updated_at,status)
      values(?,?,?,?,'channel','local-desktop',?,?,?,?,'medium','ask',?,0,0,'running')`,
    ).run(
      runId,
      sessionId,
      conversationId,
      agentId,
      ord,
      target.runtime,
      modelId,
      connectionId,
      runId,
    );
    async function start(conflict = false) {
      const file = await lease();
      onTestFinished(async () => {
        await file.release();
      });
      db.prepare(
        `insert into runtime_sessions(session_id,agent_id,runtime,credential_id,cwd,
        permission_mode,guarantee_level,created_at,updated_at,state) values(?,?,?,?,?,'ask','partial',0,0,'live')`,
      ).run(sessionId, agentId, target.runtime, target.credentialId, file.cwd);
      const folder = join(file.cwd, '.agents', 'skills', 'koda-' + name);
      const spec = join(folder, 'SKILL.md');
      if (conflict) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(spec, 'Local file');
      }
      await file.beforeTurn(runId, signal);
      await file.afterTurn(runId);
      db.prepare("update runs set status='completed' where id=?").run(runId);
      return { file, spec };
    }
    return { agentId, start, lease, synced: () => files.skillsSynced(probe) };
  }
  const left = await participant(lead, 'map-left', 1);
  const right = await participant(other, 'map-right', 2);
  return { db, files, sessionId, conversationId, left, right, guardrails: m3.guardrails };
}

it.skipIf(process.platform === 'win32')(
  'L05 AC 23: a channel keeps Codex and ACP file leases until each process releases its own checkout',
  async () => {
    const { left, right, files, sessionId, guardrails } = await channel('codex');
    const first = await left.start();
    expect(left.synced()).toBe(true);
    await expect(left.lease()).rejects.toMatchObject({ code: 'guardrail.denied' });
    const opening = right.start();
    await expect(opening).resolves.toHaveProperty('file.cwd');
    const second = await opening;
    expect(first.file.cwd).not.toBe(second.file.cwd);
    expect(guardrails.runs.forSession(sessionId)).toMatchObject({
      agentId: left.agentId,
      runtime: 'codex',
    });
    expect(guardrails.runs.forSession(sessionId, left.agentId)).toMatchObject({
      agentId: left.agentId,
      runtime: 'codex',
      outputDir: first.file.cwd,
    });
    expect(guardrails.runs.forSession(sessionId, right.agentId)).toMatchObject({
      agentId: right.agentId,
      runtime: 'acp',
      outputDir: second.file.cwd,
    });
    expect(files.cli.session(left.agentId, sessionId)).toMatchObject({
      root: first.file.cwd,
      runtime: 'codex',
    });
    expect(files.cli.session(right.agentId, sessionId)).toMatchObject({
      root: second.file.cwd,
      runtime: 'acp',
    });
    for (const { spec } of [first, second])
      expect(readFileSync(spec, 'utf8')).toContain(skillForm.instructions);
    expect(left.synced()).toBe(true);
    expect(right.synced()).toBe(true);
    await first.file.release();
    expect(first.file.valid()).toBe(false);
    expect(existsSync(first.spec)).toBe(false);
    expect(files.cli.session(left.agentId, sessionId)).toBeUndefined();
    expect(second.file.valid()).toBe(true);
    expect(right.synced()).toBe(true);
    expect(existsSync(second.spec)).toBe(true);
    await second.file.release();
    expect(existsSync(second.spec)).toBe(false);
  },
);

it('R3922: a signed channel member can open first and cannot keep access after removal', async () => {
  const { db, left, right, files, conversationId, sessionId, guardrails } = await channel('acp');
  const opening = right.start();
  await expect(opening).resolves.toHaveProperty('file.cwd');
  const second = await opening;
  const first = await left.start();
  expect(right.synced()).toBe(true);
  const role = db.prepare(
    'update conversation_members set role=? where conversation_id=? and agent_id=?',
  );
  role.run('member', conversationId, left.agentId);
  expect(guardrails.runs.forSession(sessionId, left.agentId)).toBeNull();
  expect(first.file.valid()).toBe(false);
  expect(left.synced()).toBe(false);
  expect(second.file.valid()).toBe(true);
  role.run('lead', conversationId, left.agentId);
  db.prepare('delete from conversation_members where conversation_id=? and agent_id=?').run(
    conversationId,
    right.agentId,
  );
  expect(guardrails.runs.forSession(sessionId, right.agentId)).toBeNull();
  expect(second.file.valid()).toBe(false);
  expect(right.synced()).toBe(false);
  expect(files.cli.session(right.agentId, sessionId)).toBeUndefined();
  expect(first.file.valid()).toBe(true);
  expect(left.synced()).toBe(true);
});

it('R3922: an edited member checkout taints its session without retiring a different root', async () => {
  const { left, right, guardrails, sessionId } = await channel('acp');
  const first = await left.start();
  const second = await right.start();
  const original = readFileSync(first.spec, 'utf8');
  expect(guardrails.policy.taint.state(sessionId)).toBe('clean');
  writeFileSync(second.spec, 'Edited outside Koda');
  await second.file.release();
  expect(guardrails.policy.taint.state(sessionId)).toBe('tainted');
  expect(second.file.valid()).toBe(false);
  expect(first.file.valid()).toBe(true);
  expect(readFileSync(first.spec, 'utf8')).toBe(original);
  expect(left.synced()).toBe(true);
});

it('R3922: checkout warnings and signature checks follow the affected member', async () => {
  const { db, left, right, sessionId } = await channel('acp');
  const first = await left.start();
  const opening = right.start(true);
  await expect(opening).resolves.toHaveProperty('file.cwd');
  const second = await opening;
  expect(readFileSync(second.spec, 'utf8')).toBe('Local file');
  expect(
    db
      .prepare(
        "select id from messages where session_id=? and json_extract(notice,'$.key')='skills.materialize_failed'",
      )
      .all(sessionId),
  ).toHaveLength(1);
  expect(right.synced()).toBe(false);
  expect(left.synced()).toBe(true);
  db.prepare('update agents set perm_send=1-perm_send where id=?').run(left.agentId);
  expect(first.file.valid()).toBe(false);
  expect(second.file.valid()).toBe(true);
  db.prepare('update agents set perm_send=1-perm_send where id=?').run(right.agentId);
  expect(second.file.valid()).toBe(false);
});

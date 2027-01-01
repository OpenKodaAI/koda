import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { InstallKindSchema, type InstallKind } from '@koda/contracts/entities/runtime-access';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { startCliSession } from './m6-cli-fixture';
import { desktopFixture, POLL, type Desktop } from './m4-fixture';

const script = resolve('test/fixtures/m6-acp-peer.ts');
const desktop = desktopFixture(startVisionProvider, undefined, undefined, (home) => ({
  discovery: 'path',
  env: { HOME: home, PATH: home },
  helper: () => ({ command: process.execPath, args: [script] }),
}));

export const acpDesktop = () => desktop(undefined, process.platform);

export function peer(app: Desktop, name: 'Amber' | 'Indigo' | 'Grok', mode = 'ready') {
  const trace = join(app.home, name + '.log');
  return {
    name,
    mode,
    args: ['--experimental-strip-types', script, trace, name, mode],
    lines: () => (existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n') : []),
  };
}

export async function register(
  app: Desktop,
  name: 'Amber' | 'Indigo',
  { mode = 'ready', alreadyEnabled = false }: { mode?: string; alreadyEnabled?: boolean } = {},
) {
  const child = peer(app, name, mode);
  const { runtimes } = app.client;
  const { value: agent } = await runtimes.addAcpAgent({
    name,
    command: process.execPath,
    args: child.args,
  });
  const kind = InstallKindSchema.parse('acp:' + agent.id);
  const review = { id: agent.id, reviewHash: agent.reviewHash };
  expect(agent).toMatchObject({
    trusted: false,
    command: realpathSync(process.execPath),
    args: child.args,
    env: [],
  });
  await expect(runtimes.detect({ kind })).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  const enable = () => runtimes.setFlag({ kind: 'acp', enabled: true, disclosureVersion: 1 });
  if (!alreadyEnabled)
    await expect(enable()).rejects.toMatchObject({ code: 'runtime.not_installed' });
  await expect(runtimes.addLogin({ runtime: kind, isolated: true })).rejects.toMatchObject({
    code: alreadyEnabled ? 'runtime.blocked_by_policy' : 'runtime.disclosure_required',
  });
  expect(child.lines()).toEqual([]);
  expect((await runtimes.trustAcpAgent(review)).value).toMatchObject({ ...agent, trusted: true });
  const { value: detected } = await runtimes.detect({ kind });
  expect(detected).toMatchObject([{ kind, installed: true, supported: true }]);
  if (!alreadyEnabled) await enable();
  return { child, kind, review, connectionId: agent.connectionId };
}

export async function connect(
  app: Desktop,
  child: ReturnType<typeof peer>,
  kind: InstallKind,
  connectionId: string,
) {
  const { client } = app;
  const { value: login } = await client.providers.addCredential({
    connectionId,
    kind: 'cli',
    label: child.name,
  });
  expect(login).toMatchObject({ connectionId, status: 'ok', kind: 'cli', isDefault: true });
  const credentialId = login.id;
  expect(child.lines()).toEqual(['initialize ' + credentialId, 'probe']);
  expect((await client.runtimes.list({})).find((r) => r.kind === kind)?.credentials).toMatchObject([
    { id: credentialId, isolated: true, status: 'ok' },
  ]);
  const models = await client.providers.models({ connectionId });
  const selected = models.find((m) => m.slug === 'selected');
  if (!selected) throw new Error('Missing negotiated ACP model');
  expect(selected).toMatchObject({ runtime: 'acp', available: true, profileSource: 'runtime' });
  if (!selected.enabled)
    await client.providers.setModelEnabled({ modelId: selected.id, enabled: true });
  const resume = child.mode === 'resumable';
  const form = tableForm(connectionId, {
    name: child.name,
    modelId: selected.id,
    ...(resume ? { effort: 'high' } : {}),
  });
  const { agentId, conversationId, sessionId } = await startCliSession(client, form);
  const target = { agentId, sessionId };
  expect(await client.runtimes.capabilities(target)).toMatchObject({
    models: ['first', 'selected'],
    resume,
  });
  expect(await client.guardrails.enforcement(target)).toMatchObject({ runtime: 'acp', agentId });
  const send = (text: string) =>
    app.client.sessions.send({
      conversationId,
      text: child.name + '/' + text,
      delivery: 'queue',
      uploadIds: [],
    });
  return {
    app,
    child,
    credentialId,
    target,
    conversationId,
    connectionId,
    modelId: selected.id,
    send,
  };
}

type Chat = Awaited<ReturnType<typeof connect>>;

export async function twoTurns(chat: Chat) {
  const {
    app,
    child,
    credentialId,
    target: { agentId, sessionId },
    conversationId,
    connectionId,
    modelId,
    send,
  } = chat;
  const requests = app.server.requests.length;
  for (const text of ['first', 'second']) {
    const {
      value: { runId },
    } = await send(text);
    await app.waitForRun(runId);
    expect(
      app.db
        .prepare('select runtime, agent_id, session_id, model_id from runs where id=?')
        .get(runId),
    ).toEqual({ runtime: 'acp', agent_id: agentId, session_id: sessionId, model_id: modelId });
    expect(
      app.db
        .prepare(
          'select runtime,source,provider_id,credential_id,model_slug,estimated,estimate_reason,calls from usage_events where run_id=?',
        )
        .all(runId),
    ).toEqual([
      {
        runtime: 'acp',
        source: 'subscription',
        provider_id: connectionId,
        credential_id: credentialId,
        model_slug: 'selected',
        estimated: 1,
        estimate_reason: 'no-usage',
        calls: null,
      },
    ]);
  }
  const { items } = await app.client.messages.list({ conversationId, sessionId });
  expect(items.filter((m) => m.author.kind === 'agent')).toMatchObject(
    [1, 2].map((n) => ({
      author: { kind: 'agent', agentId },
      blocks: [{ type: 'text', markdown: child.name + ' reply ' + n }],
    })),
  );
  expect(
    app.db
      .prepare(
        'select runtime,credential_id,external_id,state,mediation,model_slug from runtime_sessions where session_id=? and agent_id=?',
      )
      .get(sessionId, agentId),
  ).toEqual({
    runtime: 'acp',
    credential_id: credentialId,
    external_id: 'session-' + child.name,
    state: 'live',
    mediation: 'acp',
    model_slug: 'selected',
  });
  const recorded = child.lines();
  const pid = Number(recorded.at(-1)?.split(' ').at(-1));
  expect(pid).toBeGreaterThan(0);
  expect(recorded).toEqual([
    'initialize ' + credentialId,
    'probe',
    'initialize ' + credentialId,
    'session koda',
    'selected',
    'prompt first ' + pid,
    'prompt second ' + pid,
  ]);
  expect(app.server.requests).toHaveLength(requests);
  expect(await app.calls()).toHaveLength(0);
  expect(await app.calls(chat.connectionId)).toHaveLength(0);
  return pid;
}

export async function refused(chat: Chat, code: string) {
  const { app, child, send, conversationId } = chat;
  const before = child.lines();
  const requests = app.server.requests.length;
  const runs = () =>
    app.db.prepare('select id from runs where conversation_id=?').pluck().all(conversationId);
  const ids = runs();
  await expect(send('second')).rejects.toMatchObject({ code });
  expect(runs()).toEqual(ids);
  expect(child.lines()).toEqual(before);
  expect(app.server.requests).toHaveLength(requests);
  expect(await app.calls()).toHaveLength(0);
  expect(await app.calls(chat.connectionId)).toHaveLength(0);
}

function active({ app }: Chat, pid: number) {
  return app.db
    .prepare("select pid from processes where owner='runtime' and pid=? and ended_at is null")
    .pluck()
    .get(pid);
}

export async function closeSession(chat: Chat, pid: number) {
  expect(active(chat, pid)).toBe(pid);
  await chat.app.client.sessions.clear({ conversationId: chat.conversationId });
  await retired(chat, pid);
}

export async function retired(chat: Chat, pid: number) {
  const {
    app,
    target: { sessionId, agentId },
  } = chat;
  await expect.poll(() => active(chat, pid), POLL).toBeUndefined();
  await expect
    .poll(
      () =>
        app.db
          .prepare('select state from runtime_sessions where session_id=? and agent_id=?')
          .pluck()
          .get(sessionId, agentId),
      POLL,
    )
    .toBe('idle');
}

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { startCliSession } from './m6-cli-fixture';
import { codexPeer } from '../../../../test/fixtures/m6-codex-peer';
import { copilotPeer } from '../../../../test/fixtures/m6-copilot-peer';
import { shellQuote } from '../../sandbox';
import { desktopFixture } from './m4-fixture';

type Kind = 'codex' | 'copilot';

type ProviderServer = Parameters<typeof desktopFixture>[0];

export async function withLauncher(kind: Kind, start: ProviderServer) {
  const desktop = desktopFixture(start, undefined, undefined, (home) => ({
    discovery: 'path',
    env: { HOME: home, PATH: home },
    helper: () => ({ command: process.execPath, args: [join(home, 'peer.cjs')] }),
  }));
  const app = await desktop(undefined, process.platform);
  const script = join(app.home, 'peer.cjs');
  writeFileSync(script, kind === 'codex' ? codexPeer : copilotPeer('client'));
  writeFileSync(
    join(app.home, kind),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`,
    { mode: 0o700 },
  );
  return app;
}

/** The stand-in for a CLI starts with `#!`, which Windows does not run (L05 §5.3). */
export const noLauncher = process.platform === 'win32';

export async function connectSubscription(kind: Kind, start: ProviderServer) {
  const app = await withLauncher(kind, start);
  const { client } = app;
  const detect = async () => {
    const { value } = await app.client.runtimes.detect({ kind });
    expect(value).toMatchObject([
      { kind, installed: true, supported: true, version: kind === 'codex' ? '0.178.0' : '1.0.128' },
    ]);
  };
  await detect();
  const brand = kind === 'codex' ? 'openai' : 'copilot';
  const connection = (await client.providers.list({})).find((p) => p.brand === brand);
  if (!connection) throw new Error('Missing CLI provider');
  const connectionId = connection.id;
  const flag = (enabled: boolean) =>
    app.client.runtimes.setFlag({ kind, enabled, disclosureVersion: 1 });
  await flag(true);
  const login = (
    await client.providers.addCredential({ connectionId, kind: 'cli', label: 'Scripted' })
  ).value;
  expect(login).toMatchObject({ kind: 'cli', status: 'ok', connectionId });
  const models = await client.providers.models({ connectionId });
  const model = models.find((m) => m.slug === kind + '-fixture');
  if (!model) throw new Error('Missing model from the CLI probe');
  expect(model).toMatchObject({
    runtime: kind,
    available: true,
    profileSource: 'runtime',
    efforts: ['medium', 'high'],
  });
  const modelId = model.id;
  if (!model.enabled) await client.providers.setModelEnabled({ modelId, enabled: true });
  const form = tableForm(connectionId, { modelId });
  const { agentId, conversationId, sessionId } = await startCliSession(client, form);
  const lines = (name: string) => readFileSync(join(app.home, name), 'utf8').trim().split('\n');
  const trace = () => lines('trace');
  const children = () => lines('children').map(Number);
  const live = () =>
    app.db
      .prepare("select pid from processes where owner='runtime' and ended_at is null")
      .pluck()
      .all();
  expect(trace()).toEqual(['account', 'models']);
  const httpRequests = app.server.requests.length;
  const send = async (text: string) =>
    (await app.client.sessions.send({ conversationId, text, delivery: 'queue', uploadIds: [] }))
      .value.runId;
  async function noNative() {
    expect(await app.calls()).toHaveLength(0);
    expect(await app.calls(connectionId)).toHaveLength(0);
    // Core refreshes the catalogue and discovers local providers again on boot.
    const discovery = ['/api.json', '/api/version', '/api/v0/models', '/api/tags'];
    const unexpected = app.server.requests
      .slice(httpRequests)
      .filter(({ method, path }) => method !== 'GET' || !discovery.includes(path));
    expect(unexpected.map(({ method, path }) => [method, path.split('?')[0]])).toEqual([]);
  }
  async function complete(text: string, index: number) {
    const runId = await send(text);
    await app.waitForRun(runId);
    expect(live()).toEqual([children().at(-1)]);
    expect(
      app.db.prepare('select session_id,agent_id,runtime,model_id from runs where id=?').get(runId),
    ).toEqual({ session_id: sessionId, agent_id: agentId, runtime: kind, model_id: modelId });
    expect(
      app.db
        .prepare(
          'select runtime,credential_id,permission_mode,state from runtime_sessions where session_id=? and agent_id=?',
        )
        .get(sessionId, agentId),
    ).toEqual({ runtime: kind, credential_id: login.id, permission_mode: 'ask', state: 'live' });
    expect(
      app.db
        .prepare(
          'select runtime,credential_id,model_id,source,input_tokens,output_tokens,billed_micro from usage_events where run_id=?',
        )
        .all(runId),
    ).toEqual([
      {
        runtime: kind,
        credential_id: login.id,
        model_id: modelId,
        source: 'subscription',
        input_tokens: 10 + index,
        output_tokens: 2 + index,
        billed_micro: 0,
      },
    ]);
    const { items } = await app.client.messages.list({ conversationId });
    const replies = items.filter((message) => message.author.kind === 'agent');
    expect(replies).toHaveLength(index);
    const markdown = `Reply ${index} — received`;
    const reply = replies.at(-1);
    expect(reply).toMatchObject({
      author: { kind: 'agent', agentId },
      sessionId,
      blocks: [{ type: 'text', markdown }],
    });
    expect(
      app.db
        .prepare(
          `
        select message_id, json_extract(payload,'$.block.markdown') as markdown
        from session_events where run_id=? and type='message.block_closed'
        and json_extract(payload,'$.block.type')='text'
      `,
        )
        .all(runId),
    ).toEqual([{ message_id: reply?.id, markdown }]);
    await noNative();
  }
  function closed(count: number) {
    expect(live()).toEqual([]);
    const pids = children();
    expect(pids).toHaveLength(count);
    const ended = app.db
      .prepare("select ended_at from processes where owner='runtime' and pid=?")
      .pluck();
    for (const pid of pids) expect(ended.all(pid)).toEqual([expect.any(Number)]);
  }
  return { app, detect, flag, trace, send, complete, noNative, closed, sessionId };
}

export async function twoTurns(kind: Kind, start: ProviderServer) {
  const { app, complete, flag, send, trace, closed, noNative, sessionId } =
    await connectSubscription(kind, start);
  await complete('Check the café', 1);
  await complete('Continue with résumé', 2);
  await flag(false);
  await expect(send('Must not reach a provider')).rejects.toMatchObject({
    code: 'runtime.disclosure_required',
  });
  expect(
    app.db.prepare('select count(*) from runs where session_id=?').pluck().get(sessionId),
  ).toBe(2);
  await noNative();
  await app.restart();
  closed(1);
  expect(trace()).toEqual([
    'account',
    'models',
    kind === 'codex' ? 'thread/start' : 'session.create',
    'turn-1',
    'turn-2',
  ]);
}

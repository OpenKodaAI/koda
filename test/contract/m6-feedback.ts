import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { RUN_TERMINAL_STATES } from '@koda/contracts/entities/session';
import { headlessScenario } from './headless-scenario';
import { agentForm } from './real-core';
import { connectFakeModel } from './seed';
import { project } from './m6-real';
import { refusal, setupProject } from './m6-local';

async function completion(client: KodaClient, conversationId: string, sessionId: string) {
  // Sending acknowledges queue admission. Replay from zero in case the provider has already replied.
  const stream = await client.sessions.events(
    { conversationId, after: { sessionId, seq: 0 } },
    { signal: AbortSignal.timeout(15000) },
  );
  for await (const item of stream) {
    if (item.kind !== 'event' || item.type !== 'run.state_changed') continue;
    if (!RUN_TERMINAL_STATES.some((state) => state === item.payload.to)) continue;
    expect(item).toMatchObject({ sessionId, payload: { to: 'completed' } });
    if (!item.runId) throw new Error('Missing completed run');
    const run = await client.runs.get({ id: item.runId });
    expect(run).toMatchObject({ sessionId, state: 'completed', sessionTaint: 'tainted' });
    return;
  }
  throw new Error('The session ended before the feedback run completed');
}

async function transcript(
  client: KodaClient,
  worktreeId: string,
  sessionId: string,
  agentId: string,
) {
  const { items } = await client.conversations.list({ kind: 'session' });
  expect(items).toMatchObject([{ kind: 'session', worktreeId, agentIds: [agentId] }]);
  const [session] = items;
  if (!session) throw new Error('Missing coding session');
  const conversationId = session.id;
  await completion(client, conversationId, sessionId);
  const page = await client.messages.list({ conversationId, sessionId });
  expect(page.asOf.sessionId).toBe(sessionId);
  const inputs = page.items.filter((m) => m.author.kind === 'user');
  expect(inputs).toHaveLength(1);
  const text = inputs[0]?.blocks.find((b) => b.type === 'text')?.markdown;
  expect(text).toContain('source="forge"');
  expect(text).toContain('Please review this change');
  expect(text).not.toContain('Not selected');
  expect(text).toContain('"codeContext":["first","second","third"]');
  const replies = page.items.filter((m) => m.author.kind === 'agent');
  expect(replies).toMatchObject([
    { author: { agentId }, status: 'complete', blocks: [{ type: 'text', markdown: 'ok' }] },
  ]);
}

export async function realFeedback() {
  const scenario = await headlessScenario();
  try {
    const { dirs, provider } = scenario;
    const { root } = await project(await realpath(dirs.home), dirs.temp, 'sha256');
    const path = 'note.txt';
    await writeFile(join(root, path), 'first\nsecond\nthird\n');
    const { client, calls } = await scenario.start(undefined, true);
    await client.vault.setup({ method: 'passphrase', passphrase: 'contract fixture only' });
    const { repoId, worktreeId: scope } = await setupProject({
      name: 'real',
      client,
      calls,
      close: scenario.close,
    });
    const { code } = client;
    const point = { scope, path, line: 2, side: 'new' as const };
    const { value: note } = await code.addNote({ ...point, body: 'Please review this change' });
    const { value: other } = await code.addNote({ ...point, body: 'Not selected' });
    const send = () => code.sendNotes({ scope, noteIds: [note.id] });
    await refusal(send(), 'code.no_session');
    expect((await code.listNotes({ scope })).map((n) => n.sentToAgent)).toEqual([false, false]);
    const model = await connectFakeModel(client, provider.url);
    const { value: agent } = await client.agents.create({ form: agentForm(model, 'ask') });
    await code.updateProject({ repoId, reviewerAgentId: agent.id });
    const {
      value: { sessionId },
    } = await send();
    await transcript(client, scope, sessionId, agent.id);
    const saved = await code.listNotes({ scope });
    expect(saved.find((n) => n.id === note.id)?.sentToAgent).toBe(true);
    expect(saved.find((n) => n.id === other.id)?.sentToAgent).toBe(false);
  } finally {
    await scenario.close();
  }
}

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as z from 'zod';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  testKeyWrapper,
} from '../../src/core/api/testing';
import { tableForm } from '../../test/fixtures/agent-validation-table';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../test/fake-provider-http';
import { recordCounter } from '../../test/fixtures/perf-record';
import { SMALL, LONG_CONVERSATION, seededCopy, seedTime } from '../seed';
import { listQueries } from './client';
import { counted } from './observed';

const List = z.object({ commands: z.array(z.string()).length(10) });
const { commands } = List.parse(
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, '../../test/contract/behaviour.list.json'), 'utf8'),
  ),
);

let server: FakeProviderServer;
let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
let cleanup: () => void;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
  const copy = await seededCopy(SMALL);
  ({ cleanup } = copy);
  t = openTestCore({}, copy.dir, {
    clockStart: seedTime(Date.now()),
    ports: {
      hostBridge: fakeHostBridge({
        'os.confirm': () => ({ confirmed: true }),
        'os.showItemInFolder': () => ({ ok: true }),
        'os.globalShortcut.register': () => ({ ok: true }),
        'vault.anchorRead': () => ({ unsupported: true }),
      }),
      keyWrapper: testKeyWrapper(),
      network: { testProviderBase: server.url },
    },
  });
  client = createInProcessClient(t.core, 'local-desktop');
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
});
afterAll(async () => {
  t.close();
  cleanup();
  await server.close();
});

const openForm = () =>
  client.secrets
    .createForm({
      purposeKey: 'integrations.mcpManage.secret',
      target: { kind: 'mcp' },
      fields: [
        { name: 'value', label: 'MCP', kind: 'secret', secretKind: 'generic', required: true },
      ],
    })
    .then(({ value }) => value.requestId);

/** What has to be there first, and then the one call that is counted. */
async function prepared(): Promise<Record<string, () => Promise<unknown>>> {
  const model = await connectFakeOllama(client, server.url);
  const form = tableForm(model.providerId, { modelId: model.modelId });
  const agent = (await client.agents.create({ form })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  const sent = await client.sessions.send({
    conversationId: dm.id,
    text: 'Hello',
    uploadIds: [],
    delivery: 'queue',
  });
  await client.runs.stop({ conversationId: dm.id });
  const { runId } = sent.value;
  if (!runId) throw new Error('the message started no run');
  const approvalId = `apr_${'1'.padStart(26, '0')}` as const;
  const now = t.clock.now();
  t.core.db.write((tx) =>
    tx.conn
      .prepare(
        `insert into approvals (id, kind, blocking, tool_name, reason_codes, details, options,
           requested_at, expires_at)
         values (?, 'remote_call', 0, 'x', '[]', '[]', '["allow-once","deny"]', ?, ?)`,
      )
      .run(approvalId, now, now + 3_600_000),
  );
  const [first, second] = [await openForm(), await openForm()];
  return {
    'secrets.cancelRequested': () => client.secrets.cancelRequested({ requestId: first }),
    'settings.set': () => client.settings.set({ key: 'density', value: 'compact' }),
    'secrets.submitRequested': () =>
      client.secrets.submitRequested({ requestId: second, value: 'not-a-real-secret' }),
    'conversations.update': () => client.conversations.update({ id: dm.id, pinned: true }),
    'app.revealPath': () => client.app.revealPath({ which: 'logs' }),
    'approvals.answer': () => client.approvals.answer({ approvalId, answer: 'deny' }),
    'conversations.create': () =>
      client.conversations.create({ kind: 'session', agentIds: [agent.id] }),
    'guardrails.setBudget': () =>
      client.guardrails.setBudget({ scope: 'run', limitMicroUsd: 5_000_000 }),
    'runs.retry': () => client.runs.retry({ runId }),
    'runtimes.detect': () => client.runtimes.detect({ kind: 'codex' }),
  };
}

it('L27 AC 6: counts the statements and the rows of the ten most used commands', async () => {
  const calls = await prepared();
  expect(Object.keys(calls).sort()).toEqual(commands.toSorted());
  for (const name of commands) {
    const call = calls[name];
    if (!call) throw new Error(`no call of ${name}`);
    const { statements, rows } = await counted(t.core.db, call);
    console.warn(`[perf] ${name}: ${String(statements)} statements, ${String(rows)} rows`);
    recordCounter(`${name}.statements`, statements);
    recordCounter(`${name}.rows`, rows);
    expect(statements).toBeGreaterThan(0);
  }
});

it('counts the statements of the query behind each list', async () => {
  for (const [name, query] of Object.entries(listQueries(client, LONG_CONVERSATION))) {
    await query();
    const { statements, rows } = await counted(t.core.db, query);
    console.warn(`[perf] ${name}: ${String(statements)} statements`);
    recordCounter(`${name}.statements`, statements);
    expect(rows, name).toBe(0);
  }
});

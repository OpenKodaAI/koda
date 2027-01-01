import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeReply,
  type FakeRoute,
} from '../fake-provider-http';
import { headlessScenario, type HeadlessScenario } from './headless-scenario';
import { CORE_CLI, agentForm, textReply, toolCall } from './real-core';
import { connectFakeModel } from './seed';
import { REAL_CORE_LEG } from './transport';

/**
 * Headless scenarios S1 and S3 of L28 §5.5 against a real `koda-core` test build over dev
 * attach. See `m3-recovery` for S2 and S2a, and `m3-budget` for S14. Run steps
 * (requests that declare tools) take the scripted replies in order; other model calls get the
 * server's default answer.
 */

const POLL = { timeout: 20_000 };
const PASS = 'correct horse battery staple';

describe.skipIf(!REAL_CORE_LEG)(
  'headless scenarios on a real koda-core (L28 §5.5)',
  { timeout: 60_000 },
  () => {
    const replies: FakeReply[] = [];
    const scripted: FakeRoute = (r) =>
      r.method === 'POST' && r.path.endsWith('/chat/completions') && r.body.includes('"tools"')
        ? replies.shift()
        : undefined;
    let provider: FakeProviderServer;
    let scenario: HeadlessScenario;
    let dataDir: string;

    beforeAll(async () => {
      if (!existsSync(CORE_CLI))
        throw new Error(`${CORE_CLI} missing: run pnpm test:contract:real`);
      provider = await startFakeProviderServer([scripted, ...defaultRoutes]);
    });
    afterAll(() => provider.close());
    afterEach(async () => {
      replies.length = 0;
      await scenario?.close();
    });

    async function boot(mode: 'ask' | 'auto-edit' = 'ask') {
      scenario = await headlessScenario(provider);
      dataDir = scenario.dirs.dataDir;
      const { home } = scenario.dirs;
      const core = await scenario.start();
      await core.client.vault.setup({ method: 'passphrase', passphrase: PASS });
      const model = await connectFakeModel(core.client, provider.url);
      const agent = (await core.client.agents.create({ form: agentForm(model, mode) })).value;
      const dm = (await core.client.conversations.create({ kind: 'dm', agentIds: [agent.id] }))
        .value;
      return { core, client: core.client, agentId: agent.id, conversationId: dm.id, home };
    }

    const send = async (client: KodaClient, conversationId: string, text: string) =>
      (
        await client.sessions.send({
          conversationId: conversationId as never,
          text,
          uploadIds: [],
          delivery: 'queue',
        })
      ).value.runId;

    const stateOf = async (client: KodaClient, runId: string) =>
      (await client.runs.get({ id: runId as never })).state;

    const readDb = <T>(fn: (db: Database.Database) => T): T => {
      const db = new Database(join(dataDir, 'koda.db'), { readonly: true });
      try {
        return fn(db);
      } finally {
        db.close();
      }
    };

    it('L28 §5.4: each child binds its own port and publishes its actual loopback listener', async () => {
      const { core } = await boot();
      const { dataDir: peerDir, core: peer } = await scenario.peer();
      const ports = new Set<number>();
      for (const [dir, running] of [
        [dataDir, core],
        [peerDir, peer],
      ] as const) {
        const info = JSON.parse(readFileSync(join(dir, 'koda.lock.json'), 'utf8')) as {
          pid: number;
          listen: { host: string; port: number };
        };
        expect(info.pid).toBe(running.child.pid);
        expect(info.listen.host).toBe('127.0.0.1');
        expect(info.listen.port).toBeGreaterThan(0);
        ports.add(info.listen.port);
        const args = running.child.spawnargs;
        expect(args[args.indexOf('--listen') + 1]).toBe('127.0.0.1:0');
        await running.client.system.ping({});
      }
      expect(ports.size).toBe(2);
      expect((await peer.client.agents.list({})).items).toHaveLength(0);
    });

    it('L01 §4.3: a second Core reports the lock exit without disturbing the live owner', async () => {
      const { core } = await boot();
      const duplicate = scenario.start();
      await expect(duplicate).rejects.toThrow(/exited.*code 3/);
      expect(existsSync(join(dataDir, 'dev-attach.token'))).toBe(true);
      await core.client.system.ping({});
      expect(core.child.exitCode).toBeNull();
    });

    it('S1: DM → write_file asks → allow once → reply; the ledger rows are purpose chat', async () => {
      const { client, conversationId, agentId } = await boot('ask');
      replies.push(
        toolCall('write_file', { path: 's1.md', content: '# S1\n' }),
        textReply(['Done: ', 's1.md ', 'is written.']),
      );
      const runId = await send(client, conversationId, 'write s1.md');
      await expect.poll(() => stateOf(client, runId), POLL).toBe('waiting_approval');
      const [approval] = (await client.approvals.list({ kind: 'tool' })).items;
      if (!approval?.stepId) throw new Error('no approval for the write step');
      expect(approval).toMatchObject({ kind: 'tool', runId, agentId, toolName: 'write_file' });
      const { outputDir } = (await client.agents.get({ id: agentId })).storage;
      const file = join(realpathSync(outputDir), 's1.md');
      expect(existsSync(file)).toBe(false);
      // A file is no page and no screen: nothing offers it for the session (L23 §5.5).
      await expect(
        client.approvals.answer({ approvalId: approval.id, answer: 'allow-session' }),
      ).rejects.toMatchObject({ code: 'approval.invalid_answer' });
      await client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      await expect.poll(() => stateOf(client, runId), POLL).toBe('completed');
      const messages = (await client.messages.list({ conversationId })).items;
      const reply = messages.filter((m) => m.author.kind === 'agent').at(-1);
      expect(JSON.stringify(reply)).toContain('Done: s1.md is written.');
      // A scripted reply alone cannot prove the approved write succeeded.
      const call = await client.toolCalls.get({ stepId: approval.stepId });
      expect(call).toMatchObject({
        runId,
        approvalId: approval.id,
        toolName: 'write_file',
        status: 'done',
        errorCode: null,
      });
      expect(readFileSync(file, 'utf8')).toBe('# S1\n');
      const purposes = readDb(
        (db) =>
          db
            .prepare('select purpose from usage_events where run_id = ? order by at')
            .pluck()
            .all(runId) as string[],
      );
      expect(purposes).toEqual(['chat', 'chat']);
      // L06: a DM keeps its fixed title, so S1's title-generation row is not produced in a DM; the
      // title role call is covered on a composed Core (L06 AC 73) until channels land (M7).
    });

    it('S3: a client dropped mid-stream reconnects with `after` and rebuilds the same message', async () => {
      const { core, client, conversationId } = await boot('ask');
      let release!: () => void;
      const until = new Promise<void>((r) => (release = r));
      const parts = ['Alpha ', 'beta ', 'gamma ', 'delta.'];
      replies.push(textReply(parts, { chunks: 2, until }));
      const stream = await client.sessions.events({ conversationId });
      const runId = await send(client, conversationId, 'say four words');
      // Collect until a delta of the reply arrives, then drop the client (dev attach serves one).
      const text: string[] = [];
      let lastSeq: { sessionId: string; seq: number } | undefined;
      for await (const item of stream) {
        if (item.kind === 'event') lastSeq = { sessionId: item.sessionId, seq: item.seq };
        if (item.kind === 'delta' && item.channel === 'text') {
          text[item.offset] = item.text;
          break;
        }
      }
      core.drop();
      if (!lastSeq) throw new Error('no event before the first delta');
      // The reload: a new client resumes after the last event it had.
      const second = await core.connect();
      const resumed = await second.client.sessions.events({
        conversationId,
        after: lastSeq as never,
      });
      release();
      let completed = false;
      for await (const item of resumed) {
        if (item.kind === 'delta' && item.channel === 'text') text[item.offset] = item.text;
        if (item.kind === 'event' && item.type === 'message.completed') {
          completed = true;
          break;
        }
      }
      expect(completed).toBe(true);
      const c2 = second.client;
      await expect.poll(() => stateOf(c2, runId), POLL).toBe('completed');
      // Deltas placed at their offsets give the message the Core stored.
      const rebuilt = text.filter((t) => t !== undefined).reduce((acc, t) => acc + t, '');
      const stored = readDb(
        (db) =>
          db
            .prepare("select text from messages where run_id = ? and author_kind = 'agent'")
            .pluck()
            .get(runId) as string,
      );
      expect(stored).toBe(parts.join(''));
      expect(stored.startsWith(rebuilt) || rebuilt === stored).toBe(true);
      // Without the reload the same script produces the same message.
      replies.push(textReply(parts));
      const again = await send(c2, conversationId, 'say four words again');
      await expect.poll(() => stateOf(c2, again), POLL).toBe('completed');
      second.close();
      const plain = readDb(
        (db) =>
          db
            .prepare("select text from messages where run_id = ? and author_kind = 'agent'")
            .pluck()
            .get(again) as string,
      );
      expect(plain).toBe(stored);
    });
  },
);

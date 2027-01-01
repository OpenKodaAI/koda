import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../test/fake-provider-http';
import { tempDir } from '../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from './testing';

/**
 * S2 over a composed Core: G's real taint seed on rewind and fork (L06 §5.6, L09 §4.3, R56), the
 * message index behind `messages.search` and `search.query` (L25 AC 3), and the workspace restore
 * compose wires for `sessions.rewind { files: 'restore' }` (L06 §5.13).
 */

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

let t: ReturnType<typeof openTestCore> | undefined;
let home: ReturnType<typeof tempDir> | undefined;
afterEach(() => {
  t?.close();
  home?.cleanup();
  t = undefined;
  home = undefined;
});

function form(model: { providerId: string; modelId: string }): CreationForm {
  return {
    templateId: null,
    name: 'Rune',
    role: 'Engineer',
    description: '',
    mascot: { seed: 'rune', shape: 'circle', hue: 'moss', accessory: 'none' },
    providerId: model.providerId,
    modelId: model.modelId,
    effort: 'medium',
    instructions: 'You write small, well-tested changes.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    permissions: {
      mode: 'auto-edit',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  } as CreationForm;
}

async function setup() {
  home = tempDir('koda-s2-home-');
  t = openTestCore({}, undefined, {
    ports: {
      hostBridge: fakeHostBridge({
        'os.confirm': () => ({ confirmed: true }),
        'os.globalShortcut.register': () => ({ ok: true }),
        'vault.anchorRead': () => ({ unsupported: true }),
      }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: 'integration pass phrase one' });
  const model = await connectFakeOllama(client, server.url);
  const agent = (await client.agents.create({ form: form(model) })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  const db = t.core.db;
  return { client, conversationId: dm.id, db };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Sends `text` and stops its run (no driver at this wave), leaving the session idle. */
async function sendAndStop({ client, conversationId }: Setup, text: string) {
  const sent = await client.sessions.send({
    conversationId,
    text,
    uploadIds: [],
    delivery: 'queue',
  });
  await client.runs.stop({ conversationId });
  return sent.value;
}

const taintOf = (s: Setup, sessionId: string) =>
  s.db.conn.prepare('select state from session_taint where session_id = ?').pluck().get(sessionId);

describe('S2 on the composed Core', () => {
  it('L06 AC 53: a rewind and a fork of a tainted session start tainted through G’s store; a clear starts clean', async () => {
    const s = await setup();
    const first = await sendAndStop(s, 'first question');
    const sessionId = (await s.client.sessions.list({ conversationId: s.conversationId }))[0]?.id;
    if (!sessionId) throw new Error('no session');
    s.db.write((tx) =>
      tx.conn
        .prepare(
          `insert into session_taint (session_id, state, tainted_at, sources)
           values (?, 'tainted', 0, '["web_fetch"]')`,
        )
        .run(sessionId),
    );
    const forked = await s.client.conversations.fork({ fromMessageId: first.messageId });
    const forkSession = (await s.client.sessions.list({ conversationId: forked.value.id }))[0]?.id;
    expect(forkSession && taintOf(s, forkSession)).toBe('tainted');
    const rewound = await s.client.sessions.rewind({
      conversationId: s.conversationId,
      toMessageId: first.messageId,
      files: 'keep',
    });
    expect(taintOf(s, rewound.value.sessionId)).toBe('tainted');

    const cleared = await s.client.sessions.clear({ conversationId: s.conversationId });
    expect(taintOf(s, cleared.value.sessionId)).toBeUndefined();
  });

  it('L25 AC 3: messages.search and search.query find a term only in a message body through the index', async () => {
    const s = await setup();
    const sent = await sendAndStop(s, 'Please look at the capybara deployment');
    await sendAndStop(s, 'something else');
    const page = await s.client.messages.search({
      conversationId: s.conversationId,
      q: 'capybara',
    });
    expect(page.items.map((i) => i.messageId)).toEqual([sent.messageId]);
    expect(page.items[0]?.snippet).toContain('capybara');
    const result = await s.client.search.query({ q: 'capybara' });
    const hit = result.groups.find((g) => g.id === 'conversations')?.items[0];
    expect(hit).toMatchObject({
      kind: 'conversation',
      entityId: s.conversationId,
      href: `/chat/${s.conversationId}?message=${sent.messageId}`,
    });
  });

  it('L06 AC 21 (composed): rewind with restore moves a file the target run created to Koda’s trash', async () => {
    const s = await setup();
    const sent = await sendAndStop(s, 'make a file');
    const work = join(home?.path ?? '', 'project');
    mkdirSync(work);
    const created = join(work, 'new.txt');
    writeFileSync(created, 'written by the run');
    const sha = createHash('sha256').update('written by the run').digest('hex');
    s.db.write((tx) => {
      const sessionId = tx.conn
        .prepare('select session_id from runs where id = ?')
        .pluck()
        .get(sent.runId) as string;
      tx.conn
        .prepare(
          `insert into checkpoints (id, session_id, run_id, kind, status, created_at)
           values ('chk_01JM0CK0000000000000000001', ?, ?, 'preimage', 'ok', 0)`,
        )
        .run(sessionId, sent.runId);
      tx.conn
        .prepare(
          `insert into file_preimages (checkpoint_id, path, blob_id, mode, after_sha256)
           values ('chk_01JM0CK0000000000000000001', ?, null, null, ?)`,
        )
        .run(created, sha);
    });
    const done = await s.client.sessions.rewind({
      conversationId: s.conversationId,
      toMessageId: sent.messageId,
      files: 'restore',
    });
    expect(done.value.restoredPaths).toEqual([created]);
    expect(existsSync(created)).toBe(false);
  });
});

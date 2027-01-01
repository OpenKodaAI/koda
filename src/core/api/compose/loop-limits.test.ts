import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import type { FakeScriptInput } from '../../../../test/fake-model';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { urlsOf } from './runner-urls';

/**
 * L09 through the composed Core (guardrails fixer's requests to the engine): the identical call
 * rule runs in production (§5.12, AC 29), and the URLs of the user's messages are free (§5.15).
 */

const PASS = 'loop limits pass phrase';
const POLL = { timeout: 30_000 };

let server: FakeProviderServer;
let home: ReturnType<typeof tempDir>;
let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
let model: { providerId: string; modelId: string };

beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
  home = tempDir('koda-loop-limits-home-');
  t = openTestCore({}, undefined, {
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: PASS });
  model = await connectFakeOllama(client, server.url);
});
afterAll(() => {
  t.close();
  home.cleanup();
  server.close();
});

let agents = 0;
function form(): CreationForm {
  agents += 1;
  return {
    templateId: null,
    name: `Looper ${agents.toString()}`,
    role: 'Engineer',
    description: '',
    mascot: { seed: 'scribe', shape: 'circle', hue: 'moss', accessory: 'none' },
    providerId: model.providerId,
    modelId: model.modelId,
    effort: 'medium',
    instructions: 'You follow the script.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    permissions: {
      mode: 'full-access',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  } as CreationForm;
}

const turn = (stream: FakeScriptInput['turns'][number]['stream']) => ({
  stream,
  usage: { input: 100, output: 10 },
});

describe('identical calls (L09 §5.12, AC 29)', { timeout: 90_000 }, () => {
  it('the 4th identical call returns guardrail.repeated_call unexecuted; the 3rd such result fails the run', async () => {
    const agent = (await client.agents.create({ form: form() })).value;
    const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
    const db = t.core.db.conn;
    const outputDir = db
      .prepare('select output_dir from agents where id = ?')
      .pluck()
      .get(agent.id) as string;
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, 'same.md'), 'same');
    const read = turn([{ toolCall: { name: 'read_file', args: { path: 'same.md' } } }]);
    await client.test.fakeModel.load({
      connectionId: model.providerId,
      script: {
        turns: [
          read,
          ...Array.from({ length: 6 }, () => ({ when: { toolResultFor: 'read_file' }, ...read })),
        ],
      },
    });
    const sent = await client.sessions.send({
      conversationId: dm.id,
      text: 'read it again and again',
      uploadIds: [],
      delivery: 'queue',
    });
    const runId = sent.value.runId;
    await expect
      .poll(() => db.prepare('select status from runs where id = ?').pluck().get(runId), POLL)
      .toBe('failed');
    expect(db.prepare('select error_code from runs where id = ?').pluck().get(runId)).toBe(
      'limit.reached',
    );
    const calls = db
      .prepare(
        `select c.status, c.error_code from tool_calls c join steps s on s.id = c.step_id
          where c.run_id = ? order by s.ord`,
      )
      .all(runId) as { status: string; error_code: string | null }[];
    expect(calls.map((c) => c.error_code)).toEqual([
      null,
      null,
      null,
      'guardrail.repeated_call',
      'guardrail.repeated_call',
      'limit.reached',
    ]);
  });
});

describe('free URLs (L09 §5.15 effect 3)', { timeout: 90_000 }, () => {
  it('urlsOf takes URLs out of prose, without trailing punctuation', () => {
    expect(urlsOf('See https://example.org/a?b=1, and (http://x.test/y).')).toEqual([
      'https://example.org/a?b=1',
      'http://x.test/y',
    ]);
  });

  it('L09 AC 22: model prose cannot register a search result and a user URL is stored without userinfo', async () => {
    const agent = (await client.agents.create({ form: form() })).value;
    const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
    await client.test.fakeModel.load({
      connectionId: model.providerId,
      script: {
        turns: [
          turn([
            { text: 'https://model.example.test/path' },
            { toolCall: { name: 'list_dir', args: { path: '.' } } },
          ]),
          { when: { toolResultFor: 'list_dir' }, ...turn([{ text: 'Done.' }]) },
        ],
      },
    });
    const sent = await client.sessions.send({
      conversationId: dm.id,
      text: 'See https://fixture-user@docs.example.test/guide#top',
      uploadIds: [],
      delivery: 'queue',
    });
    const db = t.core.db.conn;
    await expect
      .poll(
        () => db.prepare('select status from runs where id = ?').pluck().get(sent.value.runId),
        POLL,
      )
      .toBe('completed');
    const urls = db
      .prepare('select url,source from run_urls where root_run_id = ?')
      .all(sent.value.runId);
    expect(urls).toEqual([{ url: 'https://docs.example.test/guide', source: 'user' }]);
  });

  it('a URL in the user`s message is noted for the root run before its first model call', async () => {
    const agent = (await client.agents.create({ form: form() })).value;
    const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
    await client.test.fakeModel.load({
      connectionId: model.providerId,
      script: { turns: [turn([{ text: 'Noted.' }])] },
    });
    const sent = await client.sessions.send({
      conversationId: dm.id,
      text: 'Summarise https://docs.example.org/guide#intro please.',
      uploadIds: [],
      delivery: 'queue',
    });
    const db = t.core.db.conn;
    await expect
      .poll(
        () => db.prepare('select status from runs where id = ?').pluck().get(sent.value.runId),
        POLL,
      )
      .toBe('completed');
    expect(
      db.prepare('select url, source from run_urls where root_run_id = ?').all(sent.value.runId),
    ).toEqual([{ url: 'https://docs.example.org/guide', source: 'user' }]);
  });
});

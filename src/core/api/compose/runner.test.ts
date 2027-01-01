import { terminalRun } from './testing-run';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SECURE_FORM_TTL_MS, SecureFormIdSchema } from '@koda/contracts/entities/vault';
import type { CreationForm } from '@koda/contracts/entities/agent';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { sha256Hex } from '../../workspace';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

/**
 * Chat end to end on a composed Core (M3 breakdown §2.5 step 9): `sessions.send` → S's scheduler
 * → the run driver → X's assembly → the native runtime → provider-net's funnel → the fake provider
 * server's streamed reply → the agent message, the step rows, the ledger row and L07's snapshot.
 */

const PASS = 'runner integration pass phrase';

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

async function open(languages?: string[]) {
  home = tempDir('koda-runner-home-');
  t = openTestCore({}, undefined, {
    ports: {
      hostBridge: fakeHostBridge({
        'vault.anchorRead': () => ({ unsupported: true }),
        ...(languages && {
          'os.environment': () => ({ systemLanguages: languages, reducedMotion: false }),
        }),
      }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: PASS });
  const model = await connectFakeOllama(client, server.url);
  const agent = (await client.agents.create({ form: form(model) })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  return { client, agent, dm, model, core: t.core, clock: t.clock };
}

function chatBodies() {
  return server.requests
    .filter((r) => r.method === 'POST' && r.path.endsWith('/chat/completions'))
    .map((r) => JSON.parse(r.body) as Record<string, unknown>);
}

describe('chat end to end (composed Core, fake provider)', () => {
  it('L06 §5.7 and L14 §5.4: an attachment-only send claims the receipt atomically and survives reload', async ({
    signal,
  }) => {
    const { client, dm, core } = await open();
    const body = Buffer.from('Submitted in a single transaction.');
    const sha256 = sha256Hex(body);
    const name = 'owner.txt';
    const { uploadId } = (await client.uploads.begin({ name, size: body.length, sha256 })).value;
    await client.uploads.append({ uploadId, offset: 0, bytes: body.toString('base64') });
    const { blobId } = (await client.uploads.commit({ uploadId, sha256 })).value;
    const conversationId = dm.id;
    const send = (uploadIds: (typeof uploadId)[]) =>
      client.sessions.send({ conversationId, text: '', uploadIds, delivery: 'queue' });
    const users = async () =>
      (await client.messages.list({ conversationId })).items.filter(
        (m) => m.author.kind === 'user',
      );
    await expect(send([uploadId, uploadId])).rejects.toMatchObject({ code: 'upload.not_found' });
    expect(await users()).toEqual([]);
    const { messageId, runId } = (await send([uploadId])).value;
    const attachments = [{ name, blobId, sizeBytes: body.length, mime: 'text/plain' }];
    expect(await users()).toMatchObject([{ id: messageId, attachments }]);
    const around = await client.messages.around({ conversationId, messageId });
    expect(around.items.find((m) => m.id === messageId)).toMatchObject({ attachments });
    await expect(send([uploadId])).rejects.toMatchObject({ code: 'upload.not_found' });
    expect(await users()).toHaveLength(1);
    expect(await terminalRun(core, runId, signal)).toBe('completed');
  });

  it('L07 §3: context queries expose live usage and section attribution after delivery', async ({
    signal,
  }) => {
    const { client, dm, core } = await open();
    const key = { conversationId: dm.id };
    expect((await client.context.compactions(key)).items).toEqual([]);
    const { runId } = (
      await client.sessions.send({ ...key, text: 'Measure me', uploadIds: [], delivery: 'queue' })
    ).value;
    expect(await terminalRun(core, runId, signal)).toBe('completed');
    const usage = await client.context.usage(key);
    expect(usage.limitTokens).toBeGreaterThan(0);
    expect(usage.compacting).toBe(false);
    expect(await client.context.inspect(key)).not.toHaveLength(0);
  });

  it('L07 AC 3, AC 5 end to end: a sent message gets the model reply; run, message, step, ledger row, snapshot', async () => {
    const { client, dm, core } = await open();
    const before = chatBodies().length;
    const sent = (
      await client.sessions.send({
        conversationId: dm.id,
        text: 'hello there',
        uploadIds: [],
        delivery: 'queue',
      })
    ).value;
    const status = () =>
      core.db.conn.prepare('select status from runs where id = ?').pluck().get(sent.runId);
    await expect.poll(status, { timeout: 10_000 }).toBe('completed');
    const reply = core.db.conn
      .prepare("select status, text from messages where run_id = ? and author_kind = 'agent'")
      .get(sent.runId);
    expect(reply).toEqual({ status: 'complete', text: 'ok' });
    const step = core.db.conn
      .prepare("select status, usage_event_id from steps where run_id = ? and kind = 'model'")
      .get(sent.runId) as { status: string; usage_event_id: string | null };
    expect(step.status).toBe('done');
    const ledger = core.db.conn
      .prepare('select purpose, status, run_id, input_tokens from usage_events where id = ?')
      .get(step.usage_event_id);
    expect(ledger).toMatchObject({ purpose: 'chat', status: 'ok', run_id: sent.runId });
    // L07 AC 3 end to end: the request on the wire is the assembled one, sections in order.
    const body = chatBodies()[before];
    expect(body?.['stream']).toBe(true);
    const messages = body?.['messages'] as { role: string; content: unknown }[];
    expect(messages[0]?.role).toBe('system');
    expect(messages.at(-1)).toMatchObject({ role: 'user' });
    expect(JSON.stringify(messages.at(-1))).toContain('hello there');
    expect(JSON.stringify(messages[0])).toContain('Rune');
    // L07 AC 5 end to end: the snapshot's categories sum to the reported input (5 tokens).
    const snapshot = core.db.conn
      .prepare('select source, categories from context_snapshots order by rowid desc limit 1')
      .get() as { source: string; categories: string } | undefined;
    expect(snapshot).toBeDefined();
    if (snapshot) {
      expect(snapshot.source).toBe('provider');
      const sum = (JSON.parse(snapshot.categories) as { tokens: number }[]).reduce(
        (a, c) => a + c.tokens,
        0,
      );
      expect(sum).toBe(5);
    }
  });

  it('L26 AC 8: the next turn uses the changed agent language in the system prompt', async () => {
    const { client, dm, core } = await open();
    for (const locale of ['en', 'pt-BR'] as const) {
      await client.settings.set({ key: 'agentLocale', value: locale });
      const before = chatBodies().length;
      const sent = await client.sessions.send({
        conversationId: dm.id,
        text: 'Olá',
        uploadIds: [],
        delivery: 'queue',
      });
      const status = () =>
        core.db.conn.prepare('select status from runs where id = ?').pluck().get(sent.value.runId);
      await expect.poll(status, { timeout: 10_000 }).toBe('completed');
      const messages = chatBodies()[before]?.['messages'] as { role: string; content: unknown }[];
      expect(messages[0]?.role).toBe('system');
      const prompt = JSON.stringify(messages[0]?.content);
      expect(prompt).toContain(`Reply in ${locale} unless`);
      expect(prompt).not.toContain(`Reply in ${locale === 'en' ? 'pt-BR' : 'en'} unless`);
    }
  });

  it('L26 §5.1: an agent answers in the language of the computer until somebody chooses one', async () => {
    const { client, dm, core } = await open(['pt-PT', 'en']);
    // The first run sets both to the language of the system, which is the default and leaves no row.
    await client.settings.set({ key: 'agentLocale', value: 'pt-BR' });
    const before = chatBodies().length;
    const { value } = await client.sessions.send({
      ...{ conversationId: dm.id, text: 'Go', uploadIds: [], delivery: 'queue' },
    });
    const status = () =>
      core.db.conn.prepare('select status from runs where id = ?').pluck().get(value.runId);
    await expect.poll(status, { timeout: 10_000 }).toBe('completed');
    const messages = chatBodies()[before]?.['messages'] as { content: unknown }[];
    expect(JSON.stringify(messages[0]?.content)).toContain('Reply in pt-BR unless');
  });

  it('L07 §5.2: the agent knows the name of the person it works for', async () => {
    const { client, dm, core } = await open();
    await client.profile.update({ name: 'Grace Hopper' });
    const before = chatBodies().length;
    const sent = await client.sessions.send({
      ...{ conversationId: dm.id, text: 'Hello', uploadIds: [], delivery: 'queue' },
    });
    const status = () =>
      core.db.conn.prepare('select status from runs where id = ?').pluck().get(sent.value.runId);
    await expect.poll(status, { timeout: 10_000 }).toBe('completed');
    const messages = chatBodies()[before]?.['messages'] as { content: unknown }[];
    expect(JSON.stringify(messages[0]?.content)).toContain('a local workspace of Grace Hopper.');
  });

  it('L10 AC 21: sending to an agent whose model is not reachable fails `agent.no_model`', async () => {
    const { client, dm, core } = await open();
    core.db.write((tx) => tx.conn.prepare('update models set available = 0').run());
    await expect(
      client.sessions.send({ conversationId: dm.id, text: 'hi', uploadIds: [], delivery: 'queue' }),
    ).rejects.toMatchObject({ code: 'agent.no_model' });
  });

  it('test.fakeModel.load / calls are served over the host fake model (test builds, L28 §5.6)', async () => {
    const loaded: unknown[] = [];
    t = openTestCore({}, undefined, {
      ports: {
        fakeModel: {
          load(_connectionId, script) {
            loaded.push(script);
            return { turns: 1 };
          },
          calls: () => [{ prompt: 'recorded' }],
        },
      },
    });
    const client = createInProcessClient(t.core);
    const connectionId = 'prv_01JM0CK0000000000000000099';
    const load = await client.test.fakeModel.load({
      connectionId,
      script: { turns: [{ stream: [{ text: 'hi' }] }] },
    });
    expect(load.value).toEqual({ turns: 1 });
    expect(loaded).toHaveLength(1);
    expect((await client.test.fakeModel.calls({ connectionId })).calls).toEqual([
      { prompt: 'recorded' },
    ]);
  });
});

describe('r2 #4: a secure form is a waiting input (L03 §5.4, L06 row 8)', () => {
  for (const end of ['cancel', 'expire', 'steer', 'held steer', 'stop'] as const) {
    it(`request_secret: ${end} leaves no pending form or stranded run`, async () => {
      const { client, dm, core, clock, model } = await open();
      const args = { name: 'Service', host: 'example.test', purpose: 'Connect' };
      await client.test.fakeModel.load({
        connectionId: model.providerId,
        script: {
          turns: [
            { stream: [{ toolCall: { name: 'request_secret', args } }] },
            ...(end === 'held steer'
              ? [{ stream: [{ toolCall: { name: 'fixture_slow', args: {} } }] }]
              : []),
            { stream: [{ text: 'Closed.' }] },
          ],
        },
      });
      const send = (delivery: 'queue' | 'steer') =>
        client.sessions.send({
          conversationId: dm.id,
          text: delivery === 'queue' ? 'Ask in a form' : 'Skip that',
          uploadIds: [],
          delivery,
        });
      const { runId } = (await send('queue')).value;
      const run = () =>
        core.db.conn.prepare('select status from runs where id = ?').pluck().get(runId);
      const pendingForm = () =>
        core.db.conn
          .prepare("select id, state from secure_forms where origin = 'agent' and run_id = ?")
          .get(runId) as { id: string; state: string } | undefined;
      await expect.poll(pendingForm, { timeout: 5_000 }).toMatchObject({ state: 'pending' });
      expect(run()).toBe('waiting_input');
      const requestId = SecureFormIdSchema.parse(pendingForm()?.id);
      if (end === 'cancel') {
        await client.runs.pause({ runId });
        await client.runs.resume({ runId });
        expect(run()).toBe('waiting_input');
        await client.secrets.cancelRequested({ requestId });
      } else if (end === 'expire') {
        clock.advance(SECURE_FORM_TTL_MS);
      } else if (end === 'steer') {
        expect((await send('steer')).value.runId).toBe(runId);
      } else if (end === 'held steer') {
        // The waiting form freed the sole slot. A different run holds it when the steer arrives.
        await client.settings.set({ key: 'runs.globalLimit', value: 1 });
        const other = (await client.agents.create({ form: { ...form(model), name: 'Other' } }))
          .value;
        const conversationId = (
          await client.conversations.create({ kind: 'dm', agentIds: [other.id] })
        ).value.id;
        const busy = (
          await client.sessions.send({
            conversationId,
            text: 'sleep',
            uploadIds: [],
            delivery: 'queue',
          })
        ).value.runId;
        const slow = () =>
          core.db.conn
            .prepare(
              "select status from tool_calls where run_id = ? and tool_name = 'fixture_slow'",
            )
            .pluck()
            .get(busy);
        await expect.poll(slow).toBe('running');
        expect((await send('steer')).value.runId).toBe(runId);
        expect(run()).toBe('held');
        await expect.poll(() => pendingForm()?.state).toBe('cancelled');
        await client.runs.stop({ runId: busy });
        clock.advance(5_000);
      } else {
        await client.runs.pause({ runId });
        await client.runs.stop({ runId });
      }
      await expect
        .poll(() => pendingForm()?.state)
        .toBe(end === 'expire' ? 'expired' : 'cancelled');
      await expect.poll(run, { timeout: 5_000 }).toBe(end === 'stop' ? 'cancelled' : 'completed');
      if (end === 'steer' || end === 'held steer') {
        const statuses = core.db.conn
          .prepare(
            "select json_extract(payload,'$.status') from session_events where run_id = ? and type = 'message.completed' order by seq",
          )
          .pluck()
          .all(runId);
        expect(statuses).toEqual(['steered', 'complete']);
      }
    });
  }
});

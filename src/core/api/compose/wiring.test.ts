import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { createImageCache } from '../../media';
import { tempDir } from '../../kernel/testing';
import { runVaultCli } from '../compose';
import {
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
} from '../testing';
import { accessLoaders, idOf } from './access';
import { coreRestart } from './storage';

/**
 * The ports `compose` wires between modules (M1 breakdown §2.5): each case crosses at least two
 * modules through the real router and interceptor.
 */

const KEY = '01JF0000000000000000000001';
const RUN = '01JF0000000000000000000AAB';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer();
});
afterAll(() => server.close());

/** A model the directory knows: a fake Ollama connected through public procedures. */
type Model = { providerId: string; modelId: string };

const form = (name: string, model: Model) => ({
  templateId: null,
  name,
  role: 'Engineer',
  description: 'Writes code.',
  mascot: {
    seed: name.toLowerCase(),
    shape: 'circle' as const,
    hue: 'moss' as const,
    accessory: 'none' as const,
  },
  providerId: model.providerId,
  modelId: model.modelId,
  effort: 'medium' as const,
  instructions: 'You write small, well-tested changes.',
  tools: [],
  skills: [],
  disabledSkills: [],
  knowledge: [],
});

const starter = (id: 'lead' | 'builder' | 'reviewer', name: string) => ({ id, name, role: 'Role' });

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

function open() {
  const home = tempDir('koda-home-');
  const t = openTestCore({}, undefined, { ports: { osUser: fakeOsUser({ homeDir: home.path }) } });
  cleanups.push(home.cleanup, t.close);
  const client = createInProcessClient(t.core);
  return { t, home: home.path, client, model: () => connectFakeOllama(client, server.url) };
}

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error).code;
  }
}

it('L26 §3: reveal the current agent output by id only on the local desktop', async () => {
  const home = tempDir('koda-agent-home-');
  const host = fakeHostBridge({
    'os.showItemInFolder': () => ({ ok: true }),
    'vault.anchorRead': () => ({ unsupported: true }),
  });
  const t = openTestCore({}, undefined, {
    ports: { hostBridge: host, osUser: fakeOsUser({ homeDir: home.path }) },
  });
  cleanups.push(home.cleanup, t.close);
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  const model = await connectFakeOllama(client, server.url);
  const agent = (await client.agents.create({ form: form('Mira', model) })).value;
  const input = { which: 'agentOutput', agentId: agent.id } as const;
  const device = createInProcessClient(t.core, 'device:dev_01JF0000000000000000000000');
  expect(await codeOf(device.app.revealPath(input))).toBe('rpc.forbidden');
  expect(
    await codeOf(client.app.revealPath({ ...input, agentId: 'agt_01JF0000000000000000000000' })),
  ).toBe('agent.not_found');
  await client.app.revealPath(input);
  expect(host.calls.filter((c) => c.method === 'os.showItemInFolder').map((c) => c.params)).toEqual(
    [{ path: agent.storage.outputDir }],
  );
});

it('L02 AC 42: exporting through the native picker grants only the selected file and waits for confirmation', async () => {
  const out = tempDir('koda-picker-');
  const chosen = join(out.path, 'chosen.zip');
  let path: string | null = null;
  let confirmed = false;
  const host = fakeHostBridge({
    'os.pickSave': () => ({ path }),
    'os.confirm': () => ({ confirmed }),
  });
  const t = openTestCore({}, undefined, {
    ports: { hostBridge: host, osUser: fakeOsUser({ homeDir: out.path }) },
  });
  cleanups.push(out.cleanup, t.close);
  const client = createInProcessClient(t.core);
  const start = () => client.storage.export({ destination: { pick: true } });
  expect(await codeOf(start())).toBe('rpc.cancelled');
  expect(host.calls.some((call) => call.method === 'os.confirm')).toBe(false);
  path = chosen;
  expect(await codeOf(start())).toBe('rpc.cancelled');
  expect(existsSync(chosen)).toBe(false);
  confirmed = true;
  path = join(t.dataDir, 'conflict.zip');
  expect(await codeOf(start())).toBe('storage.invalid_destination');
  path = chosen;
  const { value } = await start();
  expect(Object.keys(value)).toEqual(['jobId']);
  t.clock.advance(0);
  let status = '';
  for await (const frame of await client.jobs.watch({ jobId: value.jobId })) {
    if (frame.type === 'snapshot') status = frame.value.status;
  }
  expect(status).toBe('done');
  expect(existsSync(chosen)).toBe(true);
  expect(host.calls.filter((call) => call.method === 'os.pickSave')).toHaveLength(4);
});

it('L03 §3: a second client sees media grants and revocations on the vault topic', async () => {
  const { t, client } = open();
  const other = createInProcessClient(t.core);
  const host = 'media.example';
  const url = 'https://' + host + '/image';
  const cache = createImageCache({ dir: join(t.dataDir, 'cache', 'img'), clock: t.clock });
  cache.put(url, 'image/png', new Uint8Array([137, 80, 78, 71]));
  const added = await client.media.addHost({ host });
  expect((await other.media.listHosts({})).items).toContainEqual({
    host,
    source: 'user',
    pathPrefix: null,
  });
  expect(await t.core.hostCall('media.fetchImage', { url })).toMatchObject({ status: 'ok' });
  const removed = await other.media.removeHost({ host });
  expect((await client.media.listHosts({})).items.map((item) => item.host)).not.toContain(host);
  expect(await t.core.hostCall('media.fetchImage', { url })).toEqual({ status: 'blocked', host });
  const row = t.core.db.conn.prepare('select topic from change_feed where change_seq = ?').pluck();
  expect([row.get(added.changeSeq), row.get(removed.changeSeq)]).toEqual(['vault', 'vault']);
  await other.media.removeHost({ host });
  const audited = t.core.db.conn
    .prepare("select name from events where name like 'media.%' and audit = 1 order by seq")
    .pluck()
    .all();
  expect(audited).toEqual(['media.host_added', 'media.host_removed']);
});

it('L03 §5.11: a cached image cannot bypass a segment boundary of the media allow-list', async () => {
  const { t } = open();
  t.core.db.conn
    .prepare(
      "update media_allowlist set path_prefix='/u' where host='avatars.githubusercontent.com'",
    )
    .run();
  const cache = createImageCache({ dir: join(t.dataDir, 'cache', 'img'), clock: t.clock });
  for (const path of ['/u/avatar.png', '/uploads/avatar.png']) {
    const url = 'https://avatars.githubusercontent.com' + path;
    cache.put(url, 'image/png', new Uint8Array([137, 80, 78, 71]));
    const response = await t.core.hostCall('media.fetchImage', { url });
    expect(response).toMatchObject({ status: path.startsWith('/u/') ? 'ok' : 'blocked' });
  }
});

describe('agents.create idempotency (L01 §5.10)', () => {
  it('L10 AC 3: a create replayed with the same idempotencyKey returns the same agent and inserts one row', async () => {
    const { t, client, model } = open();
    const m = await model();
    const first = await client.agents.create({ form: form('Rune', m), idempotencyKey: KEY });
    const again = await client.agents.create({ form: form('Rune', m), idempotencyKey: KEY });
    expect(again.value.id).toBe(first.value.id);
    expect(t.core.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(1);
    const row = t.core.db.conn
      .prepare('select procedure, result from idempotency_keys where key = ?')
      .get(KEY) as { procedure: string; result: string };
    expect(row.procedure).toBe('agents.create');
    expect(JSON.parse(row.result)).toMatchObject({ value: { id: first.value.id } });
  });

  it('a different input with the same key is idempotency.conflict', async () => {
    const { client, model } = open();
    const m = await model();
    await client.agents.create({ form: form('Rune', m), idempotencyKey: KEY });
    expect(
      await codeOf(client.agents.create({ form: form('Other', m), idempotencyKey: KEY })),
    ).toBe('idempotency.conflict');
  });

  it('L10 AC 21: a starter without a model has a DM but cannot run and a new selection archives it without duplicates', async () => {
    const { client } = open();
    const first = await client.onboarding.createTeam({
      starters: [starter('lead', 'Nova'), starter('builder', 'Bob')],
      idempotencyKey: RUN,
    });
    expect(first.value.map((a) => [a.name, a.modelStatus])).toEqual([
      ['Nova', 'missing'],
      ['Bob', 'missing'],
    ]);
    const ids = first.value.map((a) => a.id);
    const dms = async () => (await client.conversations.list({ limit: 50 })).items;
    const initial = await dms();
    expect(initial.map((c) => c.leadAgentId).sort()).toEqual([...ids].sort());
    const bob = initial.find((c) => c.kind === 'dm' && c.leadAgentId === ids[1]);
    if (!bob) throw new Error('missing builder DM');
    await expect(
      client.sessions.send({
        conversationId: bob.id,
        text: 'Hi',
        uploadIds: [],
        delivery: 'queue',
      }),
    ).rejects.toMatchObject({ code: 'agent.no_model' });
    const again = await client.onboarding.createTeam({
      starters: [starter('lead', 'Nova')],
      idempotencyKey: RUN,
    });
    expect(again.value.map((a) => a.id)).toEqual([ids[0]]);
    expect((await client.agents.list({})).items.map((a) => a.id)).toEqual([ids[0]]);
    expect((await client.agents.list({ state: 'archived' })).items.map((a) => a.id)).toEqual([
      ids[1],
    ]);
    expect((await dms()).map((c) => c.id).sort()).toEqual(initial.map((c) => c.id).sort());
  });
});

describe('agents, conversations, settings and search (L10, L06, L26, L25)', () => {
  it('createTeam opens one DM per agent and sets the lead through the settings module', async () => {
    const { t, client } = open();
    const changes: string[] = [];
    t.core.bus.on('settings.changed', (change) => {
      const key = (change as { key?: unknown }).key;
      if (typeof key === 'string') changes.push(key);
    });
    const team = await client.onboarding.createTeam({
      starters: [starter('lead', 'Nova'), starter('builder', 'Bob')],
      idempotencyKey: RUN,
    });
    const dms = (await client.conversations.list({ limit: 50 })).items;
    expect(dms.map((c) => c.leadAgentId).sort()).toEqual(team.value.map((a) => a.id).sort());
    expect(dms.every((c) => c.kind === 'dm')).toBe(true);
    const all = await client.settings.all({});
    expect(all.workspace['workspace.leadAgentId']).toBe(team.value[0]?.id);
    expect(changes).toContain('workspace.leadAgentId');
  });

  it('deleting an agent deletes its DM (L10 §5.4 step 6)', async () => {
    const { client } = open();
    const team = await client.onboarding.createTeam({
      starters: [starter('lead', 'Nova'), starter('builder', 'Bob')],
      idempotencyKey: RUN,
    });
    const bob = team.value[1];
    if (!bob) throw new Error('no second agent');
    await client.agents.delete({ id: bob.id, confirmName: 'Bob' });
    const dms = (await client.conversations.list({ limit: 50 })).items;
    expect(dms.map((c) => c.leadAgentId)).toEqual([team.value[0]?.id]);
  });

  it('L14 AC 23: the index loads artifact extracts and rechecks live visibility before disclosing them', async () => {
    const { t, client, model } = open();
    const { id } = (await client.agents.create({ form: form('Surveyor', await model()) })).value;
    const artifact = 'art_01JF0000000000000000000000';
    t.core.db.write(({ conn }) =>
      conn
        .prepare(
          `insert into artifacts
      (id,agent_id,title,path,type,kind,source,extension,size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at,search_text)
      values(?,?,'Report','report.md','markdown','document','plain','md',23,?,0,0,0,0,'Europa and Ganymede')`,
        )
        .run(artifact, id, 'f'.repeat(64)),
    );
    await client.search.rebuild({});
    const query = () => client.search.query({ q: 'Ganymede', scope: 'artifacts' });
    const [group] = (await query()).groups;
    expect(group).toMatchObject({
      id: 'artifacts',
      items: [
        {
          entityId: artifact,
          href: `/agents/${id}?artifact=${artifact}`,
          snippet: expect.stringContaining('Ganymede'),
        },
      ],
    });
    // The query may race a queued index update after a deletion.
    t.core.db.write(({ conn }) =>
      conn.prepare("update artifacts set state='deleted' where id=?").run(artifact),
    );
    expect((await query()).groups).toEqual([]);
  });

  it('search finds agents (the agents source is registered before search.start)', async () => {
    const { client, model } = open();
    await client.agents.create({ form: form('Quixote', await model()) });
    const result = await client.search.query({ q: 'Quixote' });
    expect(JSON.stringify(result)).toContain('Quixote');
  });

  it('L10 AC 26: the folder issued before vault setup is the one created and preserved on first unlock', async () => {
    const { t, client, model } = open();
    const agent = (await client.agents.create({ form: form('Rune', await model()) })).value;
    expect(existsSync(agent.storage.outputDir)).toBe(true);
    await client.vault.setup({ method: 'passphrase', passphrase: 'new account test phrase' });
    await expect
      .poll(() =>
        t.core.db.conn.prepare('select perm_mac from agents where id = ?').pluck().get(agent.id),
      )
      .toMatch(/^vk_/);
    const reloaded = await client.agents.get({ id: agent.id });
    expect(reloaded.storage.outputDir).toEqual(agent.storage.outputDir);
    expect(
      t.core.db.conn
        .prepare("select count(*) from events where name='row_mac.invalid'")
        .pluck()
        .get(),
    ).toBe(0);
  });

  it('a workspace folder inside an agent output folder is refused (L26 §5.8)', async () => {
    const { t, client, model } = open();
    const agent = await client.agents.create({ form: form('Rune', await model()) });
    const outputDir = t.core.db.conn
      .prepare('select output_dir from agents where id = ?')
      .pluck()
      .get(agent.value.id) as string;
    const inside = join(outputDir, 'nested');
    expect(await codeOf(client.settings.set({ key: 'workspaceFolder', value: inside }))).toBe(
      'settings.invalid_value',
    );
  });
});

describe('koda-core vault (L01 §5.13, L03 §5.1)', () => {
  it('vault init sets a passphrase on a headless Core; an unknown sub-command is refused', async () => {
    const { t, client } = open();
    const asked: string[] = [];
    const io = {
      readPassphrase: (purpose: 'new' | 'current') => {
        asked.push(purpose);
        return Promise.resolve('a long enough vault passphrase 42');
      },
    };
    await runVaultCli(t.core, ['vault', 'init'], io);
    expect(asked).toEqual(['new']);
    expect((await client.vault.status({})).state).toBe('unlocked');
    await expect(runVaultCli(t.core, ['vault', 'rotate'], io)).rejects.toMatchObject({
      code: 'core.invalid_config',
    });
  });
});

describe('CoreRestart (L02 §4.4, §5.11)', () => {
  it('asks the supervisor to restart the Core; headless it only logs', () => {
    const t = openTestCore();
    cleanups.push(t.close);
    let restarts = 0;
    coreRestart({ restartNormally: () => void (restarts += 1) }, t.logger).request('wipe');
    expect(restarts).toBe(1);
    coreRestart(undefined, t.logger).request('restore');
    expect(t.sink.records.some((r) => r.msg.startsWith('no supervisor'))).toBe(true);
  });
});

describe('access loaders (L01 §3.2)', () => {
  it('dispatch by path and load nothing for any other path', async () => {
    const loader = accessLoaders({
      'agents.update': (_path, input) => Promise.resolve({ row: idOf(input) }),
    });
    expect(await loader.load('agents.update', { id: 'agt_1' }, 'local-desktop')).toEqual({
      row: 'agt_1',
    });
    expect(await loader.load('conversations.update', { id: 'x' }, 'local-desktop')).toBe(undefined);
    expect(idOf({ id: 3 })).toBeUndefined();
  });
});

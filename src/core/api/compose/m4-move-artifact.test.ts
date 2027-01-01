import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, digest, turn } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function mover() {
  const t = await desktop();
  const { agent, conversationId } = await t.chat('Mover', 'auto-edit');
  const root = realpathSync.native(agent.storage.outputDir);
  const call = async (name: string, args: object) => {
    await t.load([turn([{ toolCall: { name, args } }]), turn([{ text: 'Done.' }])]);
    const {
      value: { runId },
    } = await t.client.sessions.send({
      conversationId,
      text: 'Save',
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(runId);
    expect(
      t.db.prepare('select status,error_code from tool_calls where run_id=?').get(runId),
    ).toMatchObject({ status: 'done' });
    return runId;
  };
  const create = (path: string, content: string) =>
    call('create_artifact', {
      title: 'Draft',
      type: 'markdown',
      summary: 'Plan',
      path,
      content,
    });
  const list = async () => (await t.client.artifacts.list({ agentId: agent.id, limit: 20 })).items;
  return { t, agentId: agent.id, root, call, create, list };
}

it.each(['sub', 'one/two/three'])(
  'L14 AC 12: move_path preserves a revised artifact under %s',
  async (dir) => {
    const { t, root, agentId, call, create, list } = await mover();
    const path = 'draft.md';
    mkdirSync(join(root, dir), { recursive: true });
    for (const content of ['Draft', 'Revised']) await create(path, content);
    const [first] = await list();
    if (!first) throw new Error('Missing original');
    const before = await t.client.artifacts.get({ id: first.id });
    expect(before.versions).toHaveLength(2);
    await call('move_path', { from: path, to: dir + '/' + path });
    expect(await list()).toMatchObject([
      { id: first.id, path: join(root, dir, path), origin: first.origin },
    ]);
    const after = await t.client.artifacts.get({ id: first.id });
    expect(after.versions).toEqual(before.versions);
    expect(
      t.db.prepare('select count(*) from artifacts where agent_id=?').pluck().get(agentId),
    ).toBe(1);
  },
);

it.each(['before', 'after'])(
  'L14 §5.7: overwriting a tracked destination preserves the external edit made %s move_path',
  async (when) => {
    const { t, root, agentId, call, create, list } = await mover();
    const from = 'source.md';
    const to = 'target.md';
    await create(from, 'Moved');
    await create(to, 'Original');
    const files = await list();
    const source = files.find((item) => item.path === join(root, from));
    const target = files.find((item) => item.path === join(root, to));
    if (!source || !target) throw new Error('Missing initial artifacts');
    const edit = async () => {
      writeFileSync(target.path, 'Edited outside');
      await t.client.artifacts.rescan({ agentId });
    };
    const detail = () => t.client.artifacts.get({ id: target.id });
    const original = (await detail()).versions[0];
    expect(original).toMatchObject({ version: 1, author: 'agent' });
    const start = t.clock.now();
    if (when === 'before') {
      await edit();
      expect((await detail()).versions[0]).toMatchObject({ version: 2, author: 'external' });
    }
    const run = await call('move_path', { from, to, overwrite: true });
    if (when === 'after') await edit();
    expect(t.clock.now() - start).toBeLessThan(60_000);
    t.clock.advance(60_001);
    await t.client.artifacts.rescan({ agentId });
    expect(await list()).toMatchObject([{ id: target.id, path: target.path, currentVersion: 3 }]);
    expect((await t.client.artifacts.get({ id: source.id })).state).toBe('missing');
    const moved = when === 'before' ? 3 : 2;
    const copies = (await detail()).versions;
    expect(copies).toHaveLength(3);
    expect(copies[2]).toEqual(original);
    const copy = (version: number, author: string, text: string) => {
      const hash = digest(Buffer.from(text));
      expect(copies.find((item) => item.version === version)).toMatchObject({
        author,
        contentHash: hash,
        blobId: 'blb_' + hash,
      });
    };
    copy(moved, 'agent', 'Moved');
    copy(when === 'before' ? 2 : 3, 'external', 'Edited outside');
    expect(
      t.db
        .prepare('select run_id from artifact_versions where artifact_id=? and version=?')
        .pluck()
        .get(target.id, moved),
    ).toBe(run);
  },
);

it.each(['file', 'directory'])(
  'L14 §5.6: a tainted move_path of a %s cannot claim unrelated new or changed files',
  async (kind) => {
    const { t, root, call, create, list } = await mover();
    const prior = await create('existing.md', 'First');
    t.db
      .prepare(
        `insert into session_taint(session_id,state,exposed_at,tainted_at,sources)
       select session_id,'tainted',0,0,'[]' from runs where id=?
       on conflict(session_id) do update set state='tainted',tainted_at=0`,
      )
      .run(prior);
    const folder = kind === 'directory';
    const from = folder ? 'source' : 'source.md';
    const to = folder ? 'moved' : 'moved.md';
    const leaf = (path: string) => (folder ? join(root, path, 'notes.md') : join(root, path));
    if (folder) mkdirSync(join(root, from));
    const now = t.clock.now();
    writeFileSync(leaf(from), 'File to move');
    writeFileSync(join(root, 'moved-elsewhere.md'), 'Another author');
    writeFileSync(join(root, 'existing.md'), 'Edited outside');
    const run = await call('move_path', { from, to });
    expect(t.clock.now() - now).toBeLessThan(500);

    const files = await list();
    const moved = files.find((item) => item.path === leaf(to));
    expect(moved?.origin?.kind).toBe('conversation');
    const item = files.find((item) => item.title === 'moved-elsewhere.md');
    if (!item) throw new Error('Missing outside file');
    expect.soft(item.origin).toBeUndefined();
    const row = (path: string) =>
      t.db
        .prepare(
          `select a.run_id as origin, v.author, v.run_id as writer
       from artifacts a join artifact_versions v on v.artifact_id=a.id and v.version=a.current_version
       where a.path=?`,
        )
        .get(path);
    expect.soft(row(item.path)).toEqual({ origin: null, author: 'external', writer: null });
    expect
      .soft(row(join(root, 'existing.md')))
      .toEqual({ origin: prior, author: 'external', writer: null });
    expect.soft(row(leaf(to))).toEqual({ origin: run, author: 'agent', writer: run });
    expect(t.db.prepare('select path,sha256 from tainted_files where run_id=?').all(run)).toEqual([
      { path: leaf(to), sha256: digest(Buffer.from('File to move')) },
    ]);
  },
);

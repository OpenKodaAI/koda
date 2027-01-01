import {
  symlinkSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { fixtureGit } from '../../../test/fixtures/git';
import { createLibrary, type Library } from './library';
import { createMaterializer } from './materialize';
import { fixture, form, local } from './testing';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import { toIso } from '../kernel';

let t: ReturnType<typeof migratedTestDb>, f: ReturnType<typeof fixture>, lib: Library;
let cli: ReturnType<typeof createMaterializer>, a: ReturnType<typeof seedToolRun>, b: typeof a;
let root: string, dir: string, skill: string;
const spec = () => join(skill, 'SKILL.md');
const active = () =>
  t.db.conn.prepare('select ref_count from skill_materializations').pluck().get();
function start(run = a) {
  return cli.materialize(run.agentId, run.sessionId);
}
async function save(name: string, own?: typeof a) {
  return (await lib.service.create({ form: form(name, own?.agentId) }, local)).value;
}

beforeEach(() => {
  t = migratedTestDb();
  f = fixture(t);
  a = seedToolRun(t);
  b = seedToolRun(t);
  root = join(f.out.path, 'work');
  mkdirSync(root);
  dir = join(root, '.claude', 'skills');
  skill = join(dir, 'koda-report');
  for (const session of [a, b]) f.sessions.set(session.sessionId, { root, runtime: 'claude-cli' });
  lib = createLibrary(f.deps);
  cli = createMaterializer(lib);
});
afterEach(async () => {
  try {
    await cli.close();
  } finally {
    f.close();
  }
});

it('L12 AC 10: materializes a Claude skill outside the Git index and removes it at exit', async () => {
  const git = await fixtureGit(root);
  await git('init', '-q');
  await save('report');
  const lease = await start();
  expect(readFileSync(spec(), 'utf8')).toContain('name: koda-report');
  const exclude = readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8');
  expect(exclude).toContain('.claude/skills/koda-*');
  expect(exclude).toContain('.agents/skills/koda-*');
  expect(await git('status', '--porcelain')).toBe('');
  expect(existsSync(join(root, '.gitignore'))).toBe(false);
  await lease.release();
  expect(existsSync(skill)).toBe(false);
  expect(active()).toBeUndefined();
});
it('L12 AC 16: leases one physical copy across sessions, closes once and recovers after a crash', async () => {
  await save('report', a);
  f.sessions.set('second', { root, runtime: 'claude-cli' });
  const [one, two] = await Promise.all([start(), cli.materialize(a.agentId, 'second')]);
  expect(active()).toBe(2);
  expect(readdirSync(dir)).toEqual(['koda-report']);
  const inode = statSync(spec()).ino;
  await Promise.all([one.release(), one.release()]);
  expect(active()).toBe(1);
  expect(statSync(spec()).ino).toBe(inode);
  await two.release();
  expect(active()).toBeUndefined();
  expect(existsSync(skill)).toBe(false);
  await start();
  expect(active()).toBe(1);
  const reboot = createMaterializer(createLibrary(f.deps));
  await reboot.recover();
  expect(active()).toBeUndefined();
  expect(existsSync(skill)).toBe(false);
});

it('L12 AC 24: keeps a different agent’s same-name checkout intact and warns the second session', async () => {
  await save('report', a);
  await save('report', b);
  const one = await start();
  const inode = statSync(spec()).ino;
  const two = await start(b);
  expect(f.warnings).toContain(b.sessionId);
  expect(active()).toBe(1);
  await two.release();
  expect(statSync(spec()).ino).toBe(inode);
  await one.release();
  expect(existsSync(skill)).toBe(false);
});

it('leaves a pre-existing user folder alone', async () => {
  await save('report', a);
  mkdirSync(skill, { recursive: true });
  writeFileSync(spec(), 'Personal instructions.');
  const one = await start();
  expect(f.warnings).toContain(a.sessionId);
  expect(active()).toBeUndefined();
  await one.release();
  expect(readFileSync(spec(), 'utf8')).toBe('Personal instructions.');
});

it('L12 AC 17: preserves an outside edit before concurrent reuse and again at the next turn', async () => {
  await save('report', a);
  const one = await start();
  const original = readFileSync(spec(), 'utf8');
  writeFileSync(spec(), original + 'First edit.');
  f.sessions.set('second', { root, runtime: 'claude-cli' });
  const two = await cli.materialize(a.agentId, 'second');
  expect(readFileSync(spec(), 'utf8')).toBe(original);
  expect(f.taints).toContain(a.sessionId);
  const events = () =>
    t.db.conn
      .prepare("select count(*) from events where name='skill.external_edit_detected'")
      .pluck()
      .get();
  expect(events()).toBe(1);
  const preserved = () =>
    readdirSync(join(root, '.koda', 'skill-edits', '.claude')).filter((name) =>
      name.startsWith('koda-report.external-'),
    );
  expect(preserved()).toHaveLength(1);
  await two.release();
  writeFileSync(spec(), original + 'Second edit.');
  await one.beforeTurn();
  expect(readFileSync(spec(), 'utf8')).toBe(original);
  expect(preserved()).toHaveLength(2);
  expect(events()).toBe(2);
  expect(f.taints.filter((id) => id === a.sessionId)).toHaveLength(2);
});

it('L12 AC 11: accepting the preserved edit creates an external tainted version without file trust', async () => {
  const { id } = await save('report', a);
  const one = await start();
  const original = readFileSync(spec(), 'utf8');
  writeFileSync(spec(), original + 'Edit.');
  writeFileSync(join(skill, 'helper.txt'), 'Changed.');
  await one.beforeTurn();
  expect(readFileSync(spec(), 'utf8')).toBe(original);
  const edit = t.db.conn
    .prepare('select root,dir from skill_external_edits where skill_id=?')
    .get(id) as { root: string; dir: string };
  expect(edit.root).toBe(dir);
  expect(edit.dir).toContain(
    join(root, '.koda', 'skill-edits', '.claude', 'koda-report.external-'),
  );
  expect(readFileSync(join(edit.dir, 'SKILL.md'), 'utf8')).toBe(original + 'Edit.');
  const waiting = async (caller: ContextCaller = local) =>
    (await lib.service.get({ id }, caller)).externalEdits;
  expect(await waiting()).toEqual([{ root: dir, version: 1, detectedAt: toIso(t.clock.now()) }]);
  // Only this computer can answer, so a phone does not learn the folder.
  expect(await waiting({ ...local, principal: 'device:test' })).toEqual([]);
  const result = await cli.resolveExternalEdit({ skillId: id, root: dir, accept: true }, local);
  expect(result.value).toMatchObject({
    version: 2,
    instructions: 'Plan it.Edit.',
    scriptsTrusted: false,
  });
  expect(
    t.db.conn
      .prepare('select author,tainted from skill_versions where skill_id=? and version=2')
      .get(id),
  ).toMatchObject({ author: 'external', tainted: 1 });
  expect(await waiting()).toEqual([]);
  await cli.settle();
  expect(readFileSync(spec(), 'utf8')).toContain('Edit.');
  expect(existsSync(join(skill, 'helper.txt'))).toBe(false);
});
it('L12 AC 21: bounds search, load, files and the CLI checkout to own skills in the exact external root', async () => {
  const own = await save('report', a);
  await save('private');
  const external = join(root, 'external', t.ids.next('cnv'));
  mkdirSync(external, { recursive: true });
  f.sessions.set(a.sessionId, { root: external, runtime: 'codex', external: true });
  const audience = { external: true };
  expect(lib.index(a.agentId, audience).map((s) => s.id)).toEqual([own.id]);
  expect(lib.search(a.agentId, 'private', 10, audience)).toEqual([]);
  expect(() => lib.load(a.agentId, 'private', undefined, audience)).toThrowError(
    expect.objectContaining({ code: 'skill.not_available' }),
  );
  await expect(lib.readText(a.agentId, 'private', 'files', audience)).rejects.toMatchObject({
    code: 'skill.not_available',
  });
  const lease = await start();
  expect(readdirSync(join(external, '.agents', 'skills'))).toEqual(['koda-report']);
  expect(existsSync(join(root, '.agents'))).toBe(false);
  await lease.release();
});

it('updates a shared checkout under an active lease and retires a disabled library skill', async () => {
  const { id } = await save('report');
  await start();
  await lib.service.update(
    { id, baseVersion: 1, form: { ...form('report'), instructions: 'Changed.' } },
    local,
  );
  await cli.settle();
  expect(readFileSync(spec(), 'utf8')).toContain('Changed.');
  await lib.service.setEnabled({ agentId: a.agentId, skillId: id, enabled: false }, local);
  await cli.settle();
  expect(existsSync(skill)).toBe(false);
  expect(active()).toBeUndefined();
  await lib.service.setEnabled({ agentId: a.agentId, skillId: id, enabled: true }, local);
  await cli.settle();
  expect(existsSync(skill)).toBe(true);
});

it('leaves no stale checkout or partial replacement after a stored attachment becomes unreadable', async () => {
  const ref = await f.upload('example.txt', 'Known bytes');
  const input = {
    ...form('report', a.agentId),
    files: [{ name: ref.name, sizeBytes: ref.sizeBytes }],
  };
  const { id } = (await lib.service.create({ form: input, files: [ref] }, local)).value;
  await start();
  expect(existsSync(spec())).toBe(true);
  const item = f.deps.blobs.resolve(ref.blobId);
  if (!item) throw new Error('Missing uploaded file');
  writeFileSync(item.path, 'Other bytes');
  await lib.service.update({ id, baseVersion: 1, form: { ...input, instructions: 'New.' } }, local);
  await cli.settle();
  expect(f.warnings).toContain(a.sessionId);
  expect(existsSync(skill)).toBe(false);
  expect(active()).toBeUndefined();
  expect(readdirSync(join(root, '.koda', 'skill-edits', '.claude'))).toEqual([]);
});

it('rejects a symlinked runtime directory and never follows a forged .git file', async () => {
  await save('report');
  const external = join(f.out.path, 'not-a-worktree');
  mkdirSync(external);
  symlinkSync(external, join(root, '.claude'), 'junction');
  const one = await start();
  expect(f.warnings).toContain(a.sessionId);
  await one.release();
  expect(readdirSync(external)).toEqual([]);
  writeFileSync(join(root, '.git'), 'gitdir: ' + external + '\n');
  f.sessions.set(b.sessionId, { root, runtime: 'codex' });
  await start(b);
  expect(f.warnings).toContain(b.sessionId);
  expect(readdirSync(external)).toEqual([]);
});

it('checks authorization again on every turn and refuses changes after the edit was quarantined', async () => {
  const { id } = await save('report');
  const one = await start();
  writeFileSync(spec(), readFileSync(spec(), 'utf8') + 'Edit.');
  await one.beforeTurn();
  const dirName = t.db.conn.prepare('select dir from skill_external_edits').pluck().get();
  writeFileSync(join(String(dirName), 'SKILL.md'), 'replacement');
  await expect(
    cli.resolveExternalEdit({ skillId: id, root: dir, accept: true }, local),
  ).rejects.toMatchObject({ code: 'db.conflict' });
  expect(lib.load(a.agentId, 'report')).toMatchObject({ instructions: 'Plan it.', version: 1 });
  f.sessions.delete(a.sessionId);
  await expect(one.beforeTurn()).rejects.toMatchObject({ code: 'guardrail.denied' });
});

it('L12 AC 24: keeps the active holder when an earlier CLI session later acquires the same name', async () => {
  await start(a);
  const original = await save('report', b);
  await cli.settle();
  const holder = await start(b);
  const inode = statSync(spec()).ino;
  const added = await save('report', a);
  await cli.settle();
  const owner = () =>
    t.db.conn.prepare('select skill_id from skill_materializations where dir=?').pluck().get(skill);
  expect(owner()).toBe(original.id);
  expect(statSync(spec()).ino).toBe(inode);
  expect(f.warnings).toContain(a.sessionId);
  await holder.release();
  expect(owner()).toBe(added.id);
});

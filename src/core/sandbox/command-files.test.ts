import {
  linkSync,
  statSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../db/testing';
import { createLocalWorkspace, rootsGuard, type Workspace } from '../workspace';
import { scanRoots } from './scan';
import { createCommandFiles } from './command-files';

let t: MigratedTestDb;
let root: string;
let runId: string;
let workspace: Workspace;
let files: ReturnType<typeof createCommandFiles>;
let approvals: string[];
let changed: string[];

function build() {
  files = createCommandFiles({
    db: t.db,
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    platform: process.platform,
    review(run, count, tx) {
      expect(count).toBeGreaterThan(0);
      const id = t.ids.next('apr');
      approvals.push(id);
      tx.conn
        .prepare(
          `insert into approvals (id, kind, state, answerable_by, blocking, reason_codes,
        classes, details, options, requested_at, run_id) values (?, 'instructions.write', 'pending', 'any', 0, '[]', '[]', '[]', '[]', 0, ?)`,
        )
        .run(id, run);
      return id;
    },
    changedFiles: async (_run, paths) => {
      changed.push(...paths);
    },
  });
  workspace = createLocalWorkspace({
    guard: rootsGuard({ readRoots: [root], writeRoots: [root], denylist: [] }),
    clock: t.clock,
    token: () => t.ids.ulid(),
    trashDir: join(root, 'trash'),
    sandbox: 'active',
    review: files.review,
  });
}
const begin = () => files.start({ roots: [root], runId, stepId: 'step' });
const answer = (index: number, choice = 'allow-once') =>
  t.db.write(({ conn }) => {
    conn
      .prepare(
        "update approvals set state = 'answered', answer = ?, answered_at = 1, answered_by = 'local-desktop' where id = ?",
      )
      .run(choice, approvals[index]);
  });
async function search(mode: 'content' | 'names') {
  const matches: string[] = [];
  for await (const match of workspace.search({
    root,
    mode,
    pattern: mode === 'content' ? 'pending' : '*',
    maxResults: 100,
    caseSensitive: true,
    contextLines: 0,
  }))
    matches.push(match.path);
  return matches;
}

describe.skipIf(process.platform === 'win32')('L09 AC 45: confined instruction review', () => {
  beforeEach(() => {
    t = migratedTestDb();
    runId = seedToolRun(t).runId;
    root = join(realpathSync(t.dir), 'output');
    mkdirSync(root);
    approvals = [];
    changed = [];
    build();
  });
  afterEach(() => t.close());

  it('L09 §5.10: an interrupted CLI cannot scan or quarantine a replacement at the old root', async () => {
    await files.start({ roots: [root], runId, stepId: null, onChanges: () => undefined });
    writeFileSync(join(root, 'AGENTS.md'), 'original instructions');
    renameSync(root, root + '.previous');
    mkdirSync(root);
    const other = join(root, 'CLAUDE.md');
    writeFileSync(other, 'another user');
    const dotgit = join(root, '.git');
    writeFileSync(dotgit, 'gitdir: outside');
    build();
    await files.recover();
    expect(changed).toEqual([]);
    expect(approvals).toHaveLength(0);
    expect(readFileSync(dotgit, 'utf8')).toBe('gitdir: outside');
    expect(t.db.conn.prepare('select scan_complete from sandbox_commands').pluck().get()).toBe(0);
    renameSync(root, root + '.other');
    renameSync(root + '.previous', root);
    await files.recover();
    expect(changed).toEqual([join(root, 'AGENTS.md')]);
    expect(approvals).toHaveLength(1);
  });

  it('L09 §5.10: an initially absent CLI root can be created live but has no physical identity for restart', async () => {
    const folder = join(root, 'output');
    const start = () =>
      files.start({ roots: [folder], runId, stepId: null, onChanges: () => undefined });
    const command = await start();
    mkdirSync(folder);
    writeFileSync(join(folder, 'one.md'), 'one');
    await command.finish();
    expect(changed).toEqual([join(folder, 'one.md')]);
    renameSync(folder, folder + '.previous');
    await start();
    mkdirSync(folder);
    writeFileSync(join(folder, 'two.md'), 'two');
    build();
    await files.recover();
    expect(changed).toEqual([join(folder, 'one.md')]);
    expect(
      t.db.conn
        .prepare('select count(*) from sandbox_commands where scan_complete=0')
        .pluck()
        .get(),
    ).toBe(1);
  });

  it('L09 §5.10: the turn observer receives only the reconciled paths, once, before the gate opens', async () => {
    const stable = join(root, 'stable.md');
    const fresh = join(root, 'new.md');
    writeFileSync(stable, 'unchanged');
    const observed: string[][] = [];
    const cmd = await files.start({
      roots: [root],
      runId,
      stepId: null,
      onChanges(paths, current) {
        expect(changed).toEqual([fresh]);
        expect(current(fresh, statSync(fresh))).toBe(true);
        writeFileSync(fresh, 'different');
        expect(current(fresh, statSync(fresh))).toBe(false);
        observed.push([...paths]);
      },
    });
    writeFileSync(fresh, 'text');
    await Promise.all([cmd.finish(), cmd.finish()]);
    await cmd.finish();
    expect(observed).toEqual([[fresh]]);
  });

  it('does not follow a final .gitignore symlink even when its target is readable', async () => {
    writeFileSync(join(root, 'rules'), '*.txt');
    writeFileSync(join(root, 'ordinary.txt'), 'pending');
    symlinkSync('rules', join(root, '.gitignore'));
    const page = await workspace.listDir(root, { hidden: false, depth: 1, limit: 20 });
    expect(page.items.map((entry) => entry.name)).toContain('ordinary.txt');
    expect(await search('names')).toContain('ordinary.txt');
    expect(await search('content')).toEqual(['ordinary.txt']);
  });

  it.each(['allow-once', 'deny'])(
    'consults reviewed ignore rules only for approved bytes (%s)',
    async (choice) => {
      const file = join(root, 'AGENTS.md');
      writeFileSync(join(root, 'ordinary.txt'), 'pending');
      const cmd = await begin();
      writeFileSync(file, '*.txt');
      linkSync(file, join(root, '.gitignore'));
      await cmd.finish();
      const isVisible = async (shown: boolean) => {
        const page = await workspace.listDir(root, { hidden: true, depth: 1, limit: 20 });
        expect.soft(page.items.some((entry) => entry.name === 'ordinary.txt')).toBe(shown);
        for (const mode of ['content', 'names'] as const)
          expect.soft((await search(mode)).includes('ordinary.txt')).toBe(shown);
      };
      await isVisible(true);
      answer(0, choice);
      build();
      await isVisible(choice !== 'allow-once');
      writeFileSync(file, 'ordinary.txt');
      await isVisible(true);
    },
  );

  it('keeps pending bytes out of file reads, aliases, glob, search and listing, across restart', async () => {
    const cmd = await begin();
    const path = join(root, 'AGENTS.md');
    writeFileSync(path, 'pending');
    linkSync(path, join(root, 'alias'));
    writeFileSync(join(root, 'notes'), 'ordinary');
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
    await cmd.finish();
    expect(readFileSync(path, 'utf8')).toBe('pending');
    expect(approvals).toHaveLength(1);
    expect(changed).toContain(join(root, 'notes'));
    build();
    await expect(
      workspace.readFile(join(root, 'alias'), { offset: 0, length: 1 }),
    ).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(await search('content')).toEqual([]);
    expect(await search('names')).toEqual(['notes']);
    expect(
      (await workspace.listDir(root, { hidden: true, depth: 1, limit: 20 })).items.map(
        (e) => e.name,
      ),
    ).toEqual(['notes']);
    answer(0);
    expect(await search('content')).toEqual(['AGENTS.md', 'alias']);
    expect(await workspace.readFile(path)).toEqual(new TextEncoder().encode('pending'));
    writeFileSync(path, 'changed');
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
  });

  it('binds a symlinked instruction to its verified target and checks the whole file for a page', async () => {
    const target = join(root, 'ordinary');
    const cmd = await begin();
    writeFileSync(target, 'abc-one');
    symlinkSync('ordinary', join(root, 'AGENTS.md'));
    await cmd.finish();
    const read = () => workspace.readFile(target, { offset: 0, length: 3 });
    await expect(read()).rejects.toMatchObject({ code: 'guardrail.denied' });
    answer(0);
    expect(await read()).toEqual(new TextEncoder().encode('abc'));
    writeFileSync(target, 'abc-two');
    await expect(read()).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect((await workspace.listDir(root, { hidden: true, depth: 1, limit: 20 })).items).toEqual(
      [],
    );
  });

  it('covers support files and directory aliases in scope without following an external link', async () => {
    const cmd = await begin();
    mkdirSync(join(root, 'real'));
    mkdirSync(join(root, 'skills', 'demo'), { recursive: true });
    const helper = join(root, 'skills', 'demo', 'load.js');
    const prompt = join(root, 'real', 'prompt');
    const external = join(realpathSync(t.dir), 'elsewhere');
    mkdirSync(external);
    writeFileSync(join(external, 'outside'), 'outside');
    writeFileSync(helper, 'program');
    writeFileSync(prompt, 'pending');
    symlinkSync('real', join(root, '.claude'));
    symlinkSync(external, join(root, '.agents'));
    await cmd.finish();
    await expect(workspace.readFile(prompt)).rejects.toMatchObject({ code: 'guardrail.denied' });
    await expect(workspace.readFile(helper)).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(changed).not.toContain(join(external, 'outside'));
    expect(approvals).toHaveLength(1);
    answer(0);
    expect(await workspace.readFile(prompt)).toEqual(new TextEncoder().encode('pending'));
  });

  it('withholds new or changed real files reached through instruction aliases until reconciliation', async () => {
    const existing = join(root, 'existing');
    const unchanged = join(root, 'unchanged');
    const added = join(root, 'added');
    writeFileSync(existing, 'original');
    writeFileSync(unchanged, 'safe');
    await begin();
    writeFileSync(existing, 'pending new');
    writeFileSync(added, 'pending');
    symlinkSync('added', join(root, 'AGENTS.md'));
    symlinkSync('existing', join(root, 'CLAUDE.md'));
    expect(await workspace.readFile(unchanged)).toEqual(new TextEncoder().encode('safe'));
    for (const name of [existing, added]) {
      await expect(workspace.readFile(name)).rejects.toMatchObject({ code: 'guardrail.denied' });
    }
    build();
    await expect(workspace.readFile(existing)).rejects.toMatchObject({ code: 'guardrail.denied' });
    await files.recover();
    await expect(workspace.readFile(added)).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(approvals).toHaveLength(1);
    answer(0);
    expect(await workspace.readFile(added)).toEqual(new TextEncoder().encode('pending'));
  });

  it('rechecks the handle if an ordinary file becomes a changed instruction target mid-read', async () => {
    const path = join(root, 'notes');
    writeFileSync(path, 'initial');
    const cmd = await begin();
    let changed = false;
    const reader = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [root], writeRoots: [root], denylist: [] }),
      clock: t.clock,
      token: () => t.ids.ulid(),
      trashDir: join(root, 'trash'),
      sandbox: 'active',
      review(name, stat) {
        if (!changed) {
          changed = true;
          writeFileSync(path, 'pending version');
          symlinkSync('notes', join(root, 'CLAUDE.md'));
        }
        return files.review(name, stat);
      },
    });
    await expect(reader.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
    await cmd.finish();
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
  });

  it('keeps missing overlay directories under a canonical parent through first creation', async () => {
    const parent = join(realpathSync(t.dir), 'alias');
    symlinkSync(root, parent);
    const cache = join(parent, 'cache');
    expect(await scanRoots([cache])).toEqual([join(root, 'cache')]);
    mkdirSync(cache);
    expect(await scanRoots([cache])).toEqual([join(root, 'cache')]);
  });

  it('does not classify ordinary files from a parent directory outside the write root', async () => {
    root = join(root, '.codex', 'checkouts', 'project');
    mkdirSync(root, { recursive: true });
    build();
    const cmd = await begin();
    const name = join(root, 'ordinary');
    writeFileSync(name, 'hello');
    await cmd.finish();
    expect(approvals).toHaveLength(0);
    expect(await workspace.readFile(name)).toEqual(new TextEncoder().encode('hello'));
  });

  it('keeps a denied version quarantined after the approval and run are purged', async () => {
    const path = join(root, 'AGENTS.md');
    const cmd = await begin();
    writeFileSync(path, 'pending');
    await cmd.finish();
    answer(0, 'deny');
    t.db.write(({ conn }) => conn.prepare('delete from runs where id = ?').run(runId));
    build();
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
    expect(readFileSync(path, 'utf8')).toBe('pending');
  });

  it('uses the latest reviewed version, even after denial, same bytes and rename', async () => {
    const path = join(root, 'CLAUDE.md');
    for (const content of ['old', 'new', 'old']) {
      const cmd = await begin();
      writeFileSync(path, content);
      await cmd.finish();
    }
    expect(approvals).toHaveLength(3);
    answer(0, 'deny');
    answer(1);
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
    answer(2);
    expect(await workspace.readFile(path)).toEqual(new TextEncoder().encode('old'));
    const cmd = await begin();
    writeFileSync(path, 'other');
    await cmd.finish();
    const moved = join(root, 'moved');
    renameSync(path, moved);
    await expect(workspace.readFile(moved)).rejects.toMatchObject({ code: 'guardrail.denied' });
  });

  it('does not grant an overlapping command or lose its review on interrupted exit', async () => {
    const first = await begin();
    const path = join(root, 'GEMINI.md');
    writeFileSync(path, 'first');
    await begin();
    await first.finish();
    answer(0);
    writeFileSync(path, 'second');
    build();
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
    await files.recover();
    await files.recover();
    expect(approvals).toHaveLength(2);
    await expect(workspace.readFile(path)).rejects.toMatchObject({ code: 'guardrail.denied' });
    answer(1);
    expect(await workspace.readFile(path)).toEqual(new TextEncoder().encode('second'));
  });

  it('finds instruction, workflow, and skill changes beyond 10,000 entries with one approval', async () => {
    const cmd = await begin();
    const bulk = join(root, 'zz');
    mkdirSync(bulk);
    for (let i = 0; i <= 10000; ++i) writeFileSync(join(bulk, String(i)), '');
    for (const rel of [
      'aa/CLAUDE.md',
      '.husky/pre-commit',
      'skills/helper/SKILL.md',
      'deps/.gitlab-ci.yml',
    ]) {
      const path = join(root, rel);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, 'pending');
    }
    await cmd.finish();
    expect(approvals).toHaveLength(1);
    expect(t.db.conn.prepare('select count(*) from sandbox_instruction_files').pluck().get()).toBe(
      4,
    );
    expect(readFileSync(join(root, 'aa/CLAUDE.md'), 'utf8')).toBe('pending');
    await expect(workspace.readFile(join(root, 'skills/helper/SKILL.md'))).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
  }, 60_000);
});

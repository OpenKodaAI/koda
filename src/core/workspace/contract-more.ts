import { expect, it, vi } from 'vitest';
import type { WorkspaceFixture } from './contract';
import { WATCH_STARTUP_MS } from './local/watch';
import type { SearchMatch, WatchEvent } from './ports';
import { rulesOf } from './ssh/paths';

/** A path as the system of the workspace writes it: a Windows host is tested from another one. */
export const join = (first: string, ...rest: string[]): string =>
  rulesOf(first).join(first, ...rest);

/** The rest of the `Workspace` contract suite: tree operations, search and watch. */

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

async function collect(it: AsyncIterable<SearchMatch>): Promise<SearchMatch[]> {
  const out: SearchMatch[] = [];
  for await (const m of it) out.push(m);
  return out;
}

const DAY = 86_400_000;

export function moreWorkspaceCases(fixture: () => WorkspaceFixture) {
  it('move refuses an existing target unless overwrite, and both ends are checked', async () => {
    const f = fixture();
    await f.files.writeFile(join(f.root, 'a'), 'A');
    await f.files.writeFile(join(f.root, 'b'), 'B');
    expect(await codeOf(f.ws.move(join(f.root, 'a'), join(f.root, 'b')))).toBe(
      'tool.invalid_input',
    );
    await f.ws.move(join(f.root, 'a'), join(f.root, 'b'), { overwrite: true });
    expect(await f.files.readFile(join(f.root, 'b'), 'utf8')).toBe('A');
    expect(await codeOf(f.ws.move(join(f.root, 'b'), join(f.outside, 'b')))).toBe(
      'guardrail.outside_scope',
    );
  });

  it('copy copies a tree and copies symlinks as links, never following them', async () => {
    const f = fixture();
    await f.files.mkdir(join(f.root, 'src'));
    await f.files.writeFile(join(f.root, 'src', 'f.txt'), 'F');
    await f.files.symlink('f.txt', join(f.root, 'src', 'l'));
    await f.ws.copy(join(f.root, 'src'), join(f.root, 'dst'), {
      recursive: true,
      overwrite: false,
    });
    expect(await f.files.readFile(join(f.root, 'dst', 'f.txt'), 'utf8')).toBe('F');
    expect(await f.files.readlink(join(f.root, 'dst', 'l'))).toBe('f.txt');
    expect(
      await codeOf(
        f.ws.copy(join(f.root, 'src'), join(f.root, 'dst'), { recursive: true, overwrite: false }),
      ),
    ).toBe('tool.invalid_input');
  });

  it('symlink keeps the link and its resolved target inside the root', async () => {
    const f = fixture();
    await f.ws.symlink('target.txt', join(f.root, 'ok-link'));
    expect(await f.files.readlink(join(f.root, 'ok-link'))).toBe('target.txt');
    expect(await codeOf(f.ws.symlink(f.outside, join(f.root, 'bad-link')))).toBe(
      'guardrail.outside_scope',
    );
  });

  it('L08 AC 9: moveToTrash moves to the run trash; it is kept 7 days, then purged', async () => {
    const f = fixture();
    await f.files.mkdir(join(f.root, 'dir'));
    await f.files.writeFile(join(f.root, 'dir', 'x'), 'X');
    const { trashPath, count } = await f.ws.moveToTrash(join(f.root, 'dir'), 'run_A');
    expect(count).toBe(2);
    expect(trashPath.startsWith(join(f.trashDir, 'run_A'))).toBe(true);
    expect(await f.files.readFile(join(trashPath, 'x'), 'utf8')).toBe('X');
    expect(await f.ws.lstat(join(f.root, 'dir'))).toBeNull();
    expect(await f.purge(7 * DAY - 60_000)).toBe(0);
    expect(await f.files.readFile(join(trashPath, 'x'), 'utf8')).toBe('X');
    expect(await f.purge(7 * DAY + 60_000)).toBe(1);
    expect(await codeOf(f.files.readdir(trashPath))).not.toBe('ok');
  });

  it('search finds content with line numbers and names by glob, honouring .gitignore', async () => {
    const f = fixture();
    await f.files.mkdir(join(f.root, 'src'));
    await f.files.writeFile(join(f.root, 'src', 'a.ts'), 'one\nNeedle here\nthree\n');
    await f.files.writeFile(join(f.root, 'src', 'b.md'), 'no match\n');
    await f.files.writeFile(join(f.root, '.gitignore'), 'ignored.ts\n');
    await f.files.writeFile(join(f.root, 'ignored.ts'), 'needle\n');
    const base = { root: f.root, caseSensitive: false, contextLines: 0, maxResults: 50 };
    const content = await collect(f.ws.search({ ...base, pattern: 'needle', mode: 'content' }));
    expect(content).toEqual([{ path: 'src/a.ts', line: 2, text: 'Needle here' }]);
    const names = await collect(f.ws.search({ ...base, pattern: '*.ts', mode: 'names' }));
    expect(names.map((m) => m.path)).toEqual(['src/a.ts']);
    expect(
      await codeOf(
        collect(f.ws.search({ ...base, root: f.outside, pattern: 'x', mode: 'content' })),
      ),
    ).toBe('guardrail.outside_scope');
  });

  it('L09 §5.2 step 18: search leaves out the lines of a skipped file, and still finds its name', async () => {
    const f = fixture();
    await f.files.mkdir(join(f.root, 'certs'));
    for (const path of ['certs/server.key', 'certs/OLD.PEM', 'id_deploy', 'certs/readme.md'])
      await f.files.writeFile(join(f.root, path), 'before\nneedle\nafter\n');
    await f.files.writeFile(join(f.root, 'certs', 'empty.pem'), '');
    await f.files.writeFile(join(f.root, 'certs', '.gitignore'), 'gone.key\n');
    await f.files.writeFile(join(f.root, 'certs', 'gone.key'), 'needle\n');
    const skip = (path: string) => /(\.key|\.pem|^id_.*)$/i.test(path);
    const base = { root: f.root, caseSensitive: false, contextLines: 1, skip };
    const lines = await collect(
      f.ws.search({ ...base, pattern: 'needle', mode: 'content', maxResults: 3 }),
    );
    // What is left out does not count for the limit either.
    expect(lines.map(({ path, line }) => `${path}:${String(line)}`)).toEqual([
      'certs/readme.md:1',
      'certs/readme.md:2',
      'certs/readme.md:3',
    ]);
    const names = await collect(
      f.ws.search({ ...base, pattern: '{*.key,*.pem,id_*}', mode: 'names', maxResults: 50 }),
    );
    expect(names.map(({ path }) => path).sort()).toEqual([
      'certs/OLD.PEM',
      'certs/empty.pem',
      'certs/server.key',
      'id_deploy',
    ]);
  });

  it('R5317: a copy over a folder never writes through a link that waits in it', async () => {
    const f = fixture();
    for (const folder of ['from', 'from/sub', 'to', 'to/sub'])
      await f.files.mkdir(join(f.root, folder));
    await f.files.writeFile(join(f.root, 'from', 'sub', 'file'), 'new');
    await f.files.writeFile(join(f.outside, 'theirs'), 'old');
    await f.files.symlink(join(f.outside, 'theirs'), join(f.root, 'to', 'sub', 'file'));
    const over = f.ws.copy(join(f.root, 'from'), join(f.root, 'to'), {
      recursive: true,
      overwrite: true,
    });
    await over.catch(() => undefined);
    expect(await f.files.readFile(join(f.outside, 'theirs'), 'utf8')).toBe('old');
  });

  it('R5314: search honours the .gitignore of each folder, the nearest one first', async () => {
    const f = fixture();
    const put = (path: string, text: string) => f.files.writeFile(join(f.root, path), text);
    for (const folder of ['sub', 'sub/deep', 'out', 'keep'])
      await f.files.mkdir(join(f.root, folder));
    await put('.gitignore', '*.log\nout/\n');
    await put('sub/.gitignore', 'secret.txt\n/deep/only-here.txt\n!shown.log\n');
    await put('out/.gitignore', '!found.txt\n');
    const named = ['out/found.txt', 'sub/secret.txt', 'sub/deep/secret.txt', 'sub/other.log'];
    const seen = ['keep/secret.txt', 'sub/shown.log'];
    for (const path of [...named, ...seen, 'sub/deep/only-here.txt']) await put(path, 'needle x\n');
    const base = { root: f.root, caseSensitive: true, contextLines: 0, maxResults: 50 };
    const paths = async (pattern: string, mode: 'content' | 'names') =>
      (await collect(f.ws.search({ ...base, pattern, mode }))).map(({ path }) => path).sort();
    expect(await paths('needle', 'content')).toEqual(seen);
    expect(await paths('*.{txt,log}', 'names')).toEqual(seen);
    // What one program cannot read goes to the next one, and nothing comes back for the calls after.
    expect(await paths('needle(?= x)', 'content')).toEqual(seen);
    expect(await paths('needle', 'content')).toEqual(seen);
  });

  it('watch reports a change under the root', async () => {
    const f = fixture();
    const events: WatchEvent[] = [];
    const handle = f.ws.watch(f.root, { recursive: true, ignore: [] }, (e) => events.push(e));
    try {
      await f.files.writeFile(join(f.root, 'w.txt'), 'w');
      f.pass(WATCH_STARTUP_MS);
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 2_000 });
      expect(events.some((event) => event.path === 'w.txt' || event.path === null)).toBe(true);
    } finally {
      handle[Symbol.dispose]();
    }
  });
}

import { open } from 'node:fs/promises';
import { mkdirSync, realpathSync, symlinkSync, utimesSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../kernel';
import { tempDir } from '../kernel/testing';
import { workspaceContract } from './contract';
import { changedFileDigests, fingerprintOf, sha256Hex } from './index';
import { rootsGuard } from './guard';
import { createLocalWorkspace } from './local/local-workspace';
import { parseGitignore } from './local/gitignore';
import { fakeProc, localFixture } from './local/testing';
import { WATCH_STARTUP_MS, watchLocal } from './local/watch';
import { listeningSockets, parseProcNet } from './local/listening';
import { globMatch, parseRgLine, rgArgs } from './local/search';
import { fakeSpawner } from './testing';

workspaceContract('LocalWorkspace', localFixture);

it('L08 §5.7: names and link targets are read whole, from inside the scope only', async () => {
  const dir = tempDir();
  try {
    const root = realpathSync(dir.path);
    const inside = join(root, 'inside');
    const outside = join(root, 'outside');
    mkdirSync(inside);
    mkdirSync(outside);
    writeFileSync(join(inside, '.gitignore'), 'hidden.txt\n');
    writeFileSync(join(inside, 'hidden.txt'), '');
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(outside, join(inside, 'link'), kind);
    symlinkSync(outside, join(outside, 'link'), kind);
    const workspace = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [], writeRoots: [inside], denylist: [] }),
      clock: new FakeClock(),
      token: () => 'token',
      trashDir: join(root, 'trash'),
      sandbox: 'active',
    });
    expect((await workspace.readNames(inside)).sort()).toEqual([
      '.gitignore',
      'hidden.txt',
      'link',
    ]);
    expect(await workspace.readLink(join(inside, 'link'))).toContain('outside');
    const denied = { code: 'guardrail.scope_race' };
    await expect(workspace.readNames(join(inside, 'link'))).rejects.toMatchObject(denied);
    await expect(workspace.readNames(outside)).rejects.toMatchObject({ name: 'KodaError' });
    await expect(workspace.readLink(join(outside, 'link'))).rejects.toMatchObject({
      name: 'KodaError',
    });
  } finally {
    dir.cleanup();
  }
});

describe('L09 AC 23: verified file marks', () => {
  it('walks hidden and ignored descendants, skipping links and denied paths', async () => {
    const dir = tempDir();
    try {
      const root = realpathSync(dir.path);
      const moved = join(root, 'moved');
      const denied = join(moved, 'private');
      const distant = join(root, 'outside');
      mkdirSync(denied, { recursive: true });
      mkdirSync(distant);
      writeFileSync(join(distant, 'other.md'), 'outside');
      writeFileSync(join(denied, 'document.md'), 'private');
      writeFileSync(join(moved, '.gitignore'), '*.md');
      writeFileSync(join(moved, '.notes.md'), 'notes');
      symlinkSync(distant, join(moved, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
      const guard = rootsGuard({ readRoots: [], writeRoots: [moved], denylist: [denied] });
      const files = [];
      for await (const file of changedFileDigests([moved], guard, true)) files.push(file);
      expect(files).toHaveLength(2);
      expect(files).toContainEqual({
        path: join(moved, '.notes.md'),
        sha256: sha256Hex(new TextEncoder().encode('notes')),
      });
    } finally {
      dir.cleanup();
    }
  });
});

describe('rootsGuard (L09 §5.9 step 3)', () => {
  it('compares components, folds case where asked and denies the Win32 spelling of a name', () => {
    const guard = rootsGuard({
      readRoots: [],
      writeRoots: ['C:\\Users\\ada\\Koda'],
      denylist: ['C:/Users/ada/.ssh', 'C:/Users/ada/.vault-token'],
      caseInsensitive: true,
    });
    expect(guard('c:\\users\\ADA\\koda\\a.txt', 'write')).toBe('ok');
    expect(guard('C:\\Users\\ada\\Kodax\\a.txt', 'write')).toBe('outside_scope');
    expect(guard('C:\\Users\\ada\\.SSH\\id', 'read')).toBe('denylisted_path');
    expect(guard('C:\\Users\\ada\\.ssh.\\id', 'read')).toBe('denylisted_path');
    expect(guard('C:\\Users\\ada\\.vault-token. ', 'write')).toBe('denylisted_path');
  });
});

describe('LocalWorkspace helpers', () => {
  it.skipIf(process.platform === 'win32')(
    'L20 AC 18: reads Linux listener labels only for descendants and observes release',
    async () => {
      const dir = tempDir();
      try {
        const procRoot = fakeProc(dir.path);
        writeFileSync(join(procRoot, '101', 'comm'), 'node\n');
        const ws = createLocalWorkspace({
          clock: new FakeClock(),
          sandbox: 'unsandboxed',
          token: () => 'token',
          trashDir: dir.path,
          guard: () => 'outside_scope',
          platform: 'linux',
          procRoot,
        });
        const observed: unknown[] = [];
        expect(await ws.listListeningPorts([100], (item) => observed.push(item))).toEqual([5173]);
        expect(await ws.listListeningPorts([200], (item) => observed.push(item))).toEqual([]);
        expect(observed).toEqual([{ port: 5173, pid: 101, label: 'node' }]);
        writeFileSync(join(procRoot, 'net', 'tcp'), '');
        expect(await ws.listListeningPorts([100], (item) => observed.push(item))).toEqual([]);
      } finally {
        dir.cleanup();
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'L08 AC 26: a socket inherited by a child counts once by inode',
    async () => {
      const dir = tempDir();
      try {
        const proc = fakeProc(dir.path);
        symlinkSync('socket:[777]', join(proc, '100', 'fd', '4'));
        symlinkSync('socket:[777]', join(proc, '101', 'fd', '5'));
        const owned = await listeningSockets(proc, [100]);
        expect(owned).toEqual([{ inode: '777', pid: 100, address: '127.0.0.1', port: 5173 }]);
      } finally {
        dir.cleanup();
      }
    },
  );

  it('parses /proc/net/tcp listeners only', () => {
    const text =
      'sl local rem st\n 0: 0100007F:1F90 00000000:0000 0A 0:0 0:0 0 1 0 42 1\n 1: 00000000:0050 0:0 06 0:0 0:0 0 1 0 43\n';
    expect(parseProcNet(text)).toEqual([{ inode: '42', port: 8080, address: '127.0.0.1' }]);
  });

  it('gitignore subset: anchors, directories, negation', () => {
    const m = parseGitignore('# c\n/dist\nnode_modules/\n*.log\n!keep.log\n');
    expect(m.ignored('dist', true)).toBe(true);
    expect(m.ignored('src/dist', true)).toBe(false);
    expect(m.ignored('a/node_modules', true)).toBe(true);
    expect(m.ignored('a/node_modules/x.js', false)).toBe(true);
    expect(m.ignored('x/y.log', false)).toBe(true);
    expect(m.ignored('keep.log', false)).toBe(false);
  });

  it('builds ripgrep argv without a shell and parses its JSON output', () => {
    const opts = {
      root: '/w',
      pattern: '-rf',
      mode: 'content' as const,
      caseSensitive: false,
      contextLines: 1,
      maxResults: 5,
    };
    const args = rgArgs(opts);
    expect(args.slice(-4)).toEqual(['-e', '-rf', '--', '/w']);
    expect(args).toContain('--ignore-case');
    const line = JSON.stringify({
      type: 'match',
      data: { path: { text: '/w/src/a.ts' }, line_number: 3, lines: { text: 'x -rf\n' } },
    });
    expect(parseRgLine(opts, line)).toEqual({ path: 'src/a.ts', line: 3, text: 'x -rf' });
    expect(parseRgLine(opts, '{"type":"begin","data":{}}')).toBeNull();
    const names = { ...opts, mode: 'names', pattern: '*.MD' } as const;
    expect(parseRgLine(names, '/w/b.md')).toEqual({ path: 'b.md' });
    expect(parseRgLine({ ...names, caseSensitive: true }, '/w/b.md')).toBeNull();
  });

  it.each([
    ['src/App.ts', '*.ts', true],
    ['src/App.ts', '[A-Z]pp.{ts,js}', true],
    ['src/App.ts', '?pp.ts', true],
    ['src/App.ts', 'SRC/**', false],
    ['src/app.ts', '[A-Z]pp.ts', false],
    ['src/App.ts', '[[:upper:]]pp.ts', true],
    ['src/b.ts', '{a..c}.ts', true],
    ['\u00c9t\u00e9.md', '\u00c9*.md', true],
  ])('R5245: compares the case of a file name when it is asked to: %s, %s', (path, glob, is) => {
    expect(globMatch(path, glob, true)).toBe(is);
  });

  it('R4680: never gives ripgrep a glob, which would bring back what .gitignore names', () => {
    const base = { root: '/w', caseSensitive: false, contextLines: 0, maxResults: 5 };
    const names = rgArgs({ ...base, pattern: '*.ts', mode: 'names' });
    expect(names.join(' ')).not.toMatch(/glob/);
    expect(names).toContain('koda:*.[tT][sS]');
    const content = { ...base, pattern: 'x', mode: 'content', glob: 'src/**/*.ts' } as const;
    expect(rgArgs(content).join(' ')).not.toMatch(/glob|type/);
    const hit = (path: string) =>
      JSON.stringify({
        type: 'match',
        data: { path: { text: path }, line_number: 1, lines: { text: 'x' } },
      });
    expect(parseRgLine(content, hit('/w/src/deep/a.ts'))?.path).toBe('src/deep/a.ts');
    expect(parseRgLine(content, hit('/w/test/a.ts'))).toBeNull();
  });

  it('search runs ripgrep through the spawner when it has one', async () => {
    const f = localFixture();
    const { spawner, children } = fakeSpawner((c) => {
      c.emit(
        `${JSON.stringify({ type: 'match', data: { path: { text: join(f.root, 'a.ts') }, line_number: 1, lines: { text: 'hit\n' } } })}\n`,
      );
      c.exit(0);
    });
    const ws = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [], writeRoots: [f.root], denylist: [] }),
      clock: f.clock,
      token: () => 'abc',
      trashDir: f.trashDir,
      sandbox: 'active',
      spawner,
      rgPath: '/opt/rg',
    });
    const out = [];
    for await (const m of ws.search({
      root: f.root,
      pattern: 'hit',
      mode: 'content',
      caseSensitive: true,
      contextLines: 0,
      maxResults: 10,
    }))
      out.push(m);
    expect(out).toEqual([{ path: 'a.ts', line: 1, text: 'hit' }]);
    expect(children[0]?.request.command).toBe('/opt/rg');
    expect(children[0]?.request.sandboxed).toBe(false);
    f.cleanup();
  });

  it('L08 §5.7: a pattern that ripgrep cannot read is still searched', async () => {
    const f = localFixture();
    writeFileSync(join(f.root, 'a.txt'), 'ab\ncb\n');
    // What it says of `(?<=a)b`: nothing on its output, and 2 as its code.
    const { spawner, children } = fakeSpawner((child) => child.exit(2));
    const ws = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [], writeRoots: [f.root], denylist: [] }),
      clock: f.clock,
      token: () => 'abc',
      trashDir: f.trashDir,
      sandbox: 'active',
      spawner,
      rgPath: '/opt/rg',
    });
    const found = async (pattern: string) => {
      const out = [];
      for await (const match of ws.search({
        ...{ root: f.root, pattern, mode: 'content' as const },
        ...{ caseSensitive: true, contextLines: 0, maxResults: 10 },
      }))
        out.push(match);
      return out;
    };
    expect(await found('(?<=a)b')).toEqual([{ path: 'a.txt', line: 1, text: 'ab' }]);
    await expect(found('(')).rejects.toMatchObject({ code: 'tool.invalid_input' });
    expect(children).toHaveLength(2);
    f.cleanup();
  });

  it('L09 AC 45: filters pending names and snippets before the ripgrep result limit', async () => {
    const f = localFixture();
    const names = ['AGENTS.md', 'ignored.txt', 'visible.txt'];
    writeFileSync(join(f.root, '.gitignore'), 'ignored.txt');
    for (const name of names) writeFileSync(join(f.root, name), 'hit');
    const { spawner, children } = fakeSpawner((child) => {
      for (const name of names) {
        const path = join(f.root, name);
        const match = {
          type: 'match',
          data: { path: { text: path }, line_number: 1, lines: { text: 'hit' } },
        };
        child.emit((child.request.args.includes('--files') ? path : JSON.stringify(match)) + '\n');
      }
      child.exit(0);
    });
    const ws = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [], writeRoots: [f.root], denylist: [] }),
      clock: f.clock,
      token: () => 'abc',
      trashDir: f.trashDir,
      sandbox: 'active',
      spawner,
      rgPath: '/opt/rg',
      review: (path) => (path.endsWith('AGENTS.md') ? 'deny' : 'allow'),
    });
    try {
      for (const mode of ['names', 'content'] as const) {
        const matches = [];
        for await (const match of ws.search({
          root: f.root,
          pattern: mode === 'names' ? '*' : 'hit',
          mode,
          caseSensitive: true,
          contextLines: 0,
          maxResults: 1,
        }))
          matches.push(match.path);
        expect.soft(matches).toEqual(['visible.txt']);
        expect.soft(children.at(-1)?.request.args).toContain('--no-ignore');
      }
    } finally {
      f.cleanup();
    }
  });

  it('L08 AC 13: a dropped native startup event still invalidates the changed root', () => {
    const f = localFixture();
    const seen: (string | null)[] = [];
    const handle = f.ws.watch(f.root, { recursive: true, ignore: [] }, (event) =>
      seen.push(event.path),
    );
    try {
      // Simulate the native stream starting after the write, before it can deliver callbacks.
      writeFileSync(join(f.root, 'startup.txt'), 'first');
      utimesSync(f.root, 10, 10);
      f.clock.advance(WATCH_STARTUP_MS);
      expect(seen).toEqual([null]);
      f.clock.advance(WATCH_STARTUP_MS);
      expect(seen).toHaveLength(1);
    } finally {
      handle[Symbol.dispose]();
      f.cleanup();
    }
  });

  it('L08 AC 13: closing the handle cancels startup reconciliation', () => {
    const f = localFixture();
    const seen: (string | null)[] = [];
    const handle = f.ws.watch(f.root, { recursive: true, ignore: [] }, (event) =>
      seen.push(event.path),
    );
    try {
      handle[Symbol.dispose]();
      utimesSync(f.root, 10, 10);
      f.clock.advance(WATCH_STARTUP_MS);
      expect(seen).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it('L08 AC 13: an asynchronous native watcher error falls back to polling', async () => {
    const f = localFixture();
    const notifications: (string | null)[] = [];
    const handle = watchLocal(
      f.clock,
      f.root,
      { recursive: true, ignore: [] },
      (e) => notifications.push(e.path),
      (root, opts, listener) => {
        const watcher = watch(root, opts, listener);
        queueMicrotask(() =>
          watcher.emit('error', Object.assign(new Error('watch capacity'), { code: 'ENOSPC' })),
        );
        return watcher;
      },
    );
    try {
      await Promise.resolve();
      expect(handle.mode).toBe('polling');
      expect(handle.pollIntervalMs).toBe(2000);
      expect(notifications).toEqual([null]);
    } finally {
      handle[Symbol.dispose]();
      f.cleanup();
    }
  });

  it('the polling watcher reports itself and its interval', () => {
    const f = localFixture();
    const ws = createLocalWorkspace({
      guard: rootsGuard({ readRoots: [], writeRoots: [f.root], denylist: [] }),
      clock: f.clock,
      token: () => 'abc',
      trashDir: f.trashDir,
      sandbox: 'active',
      forcePollingWatch: true,
    });
    const handle = ws.watch(f.root, { recursive: true, ignore: [] }, () => undefined);
    expect(handle.mode).toBe('polling');
    expect(handle.pollIntervalMs).toBe(2_000);
    handle[Symbol.dispose]();
    f.cleanup();
  });
});

it('L09 AC 45: fingerprints the entire open file in blocks without moving the reader cursor', async () => {
  const dir = tempDir();
  const path = join(dir.path, 'versions');
  const bytes = Buffer.alloc(180_010, 'k');
  bytes[3] = 65;
  writeFileSync(path, bytes);
  const fh = await open(path, 'r');
  try {
    await fh.read(Buffer.alloc(3));
    expect(await fingerprintOf(fh)).toBe(sha256Hex(bytes));
    const next = Buffer.alloc(1);
    expect((await fh.read(next)).bytesRead).toBe(1);
    expect(next.toString()).toBe('A');
  } finally {
    await fh.close();
    dir.cleanup();
  }
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join, moreWorkspaceCases } from './contract-more';
import { sha256Hex } from './local/fs-ops';
import type { StreamingSpawner, Workspace } from './ports';

/**
 * The `Workspace` contract suite (L08 §5.7, AC 13): one suite parameterised by a factory. It runs
 * against `LocalWorkspace` (`local-workspace.test.ts`) and `SshWorkspace` (`ssh/*.test.ts`,
 * L24b AC 26). The fixture's `root` is a write root, `outside` is out of scope and `denied` is
 * denylisted. How a process runs differs too much to share: each implementation tests its own.
 */

/** A child of the fake spawner (`testing.ts`): its request, signals, stdin, and script controls. */
export type FakeSpawnRequest = Parameters<StreamingSpawner['spawn']>[0];

export interface FakeChild {
  request: FakeSpawnRequest;
  pid: number;
  signals: string[];
  stdin: Uint8Array[];
  stdinEnded: boolean;
  emit(text: string | Uint8Array): void;
  exit(code: number | null, signal?: string | null): void;
}

/** The files where the workspace works, touched by the test itself and not through it. */
export interface FixtureFiles {
  mkdir(path: string, options?: { recursive: boolean }): Promise<unknown>;
  writeFile(path: string, text: string): Promise<unknown>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  readdir(path: string): Promise<string[]>;
  symlink(target: string, path: string): Promise<unknown>;
  readlink(path: string): Promise<string>;
  link(from: string, path: string): Promise<unknown>;
  rm(path: string, options: { recursive: boolean }): Promise<unknown>;
}

export interface WorkspaceFixture {
  ws: Workspace;
  files: FixtureFiles;
  root: string;
  outside: string;
  denied: string;
  trashDir: string;
  /** Removes what lies in the trash longer than seven days, `ms` from now. */
  purge(ms: number): Promise<number>;
  /** Lets this much time pass for a watch. */
  pass(ms: number): void;
  cleanup(): void | Promise<void>;
}

export async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

export function workspaceContract(
  name: string,
  make: () => WorkspaceFixture | Promise<WorkspaceFixture>,
) {
  describe(`Workspace contract: ${name} (L08 AC 13)`, () => {
    let f: WorkspaceFixture;
    beforeEach(async () => {
      f = await make();
    });
    afterEach(() => f.cleanup());

    it('realpath resolves the deepest existing ancestor and appends the rest', async () => {
      expect(await f.ws.realpath(join(f.root, 'a', 'b.txt'))).toBe(join(f.root, 'a', 'b.txt'));
      await f.files.symlink(f.root, join(f.outside, 'link'));
      expect(await f.ws.realpath(join(f.outside, 'link', 'new'))).toBe(join(f.root, 'new'));
    });

    it('writeFileAtomic and readFile round-trip, with ranges and lstat', async () => {
      const path = join(f.root, 'note.txt');
      const stat = await f.ws.writeFileAtomic(path, bytes('hello world'), {});
      expect(stat.kind).toBe('file');
      expect(text(await f.ws.readFile(path))).toBe('hello world');
      expect(text(await f.ws.readFile(path, { offset: 6, length: 5 }))).toBe('world');
      expect((await f.ws.lstat(path))?.size).toBe(11);
      expect(await f.ws.lstat(join(f.root, 'missing'))).toBeNull();
      expect(await f.files.readdir(f.root)).toEqual(['note.txt']);
    });

    it('writeFileAtomic checks expectSha256 and expectMtimeMs (tool.stale_file)', async () => {
      const path = join(f.root, 'a.txt');
      const first = await f.ws.writeFileAtomic(path, bytes('one'), {});
      expect(
        await codeOf(f.ws.writeFileAtomic(path, bytes('x'), { expectSha256: 'f'.repeat(64) })),
      ).toBe('tool.stale_file');
      expect(
        await codeOf(
          f.ws.writeFileAtomic(path, bytes('x'), { expectMtimeMs: first.mtimeMs - 5_000 }),
        ),
      ).toBe('tool.stale_file');
      await f.ws.writeFileAtomic(path, bytes('two'), {
        expectSha256: sha256Hex(bytes('one')),
        expectMtimeMs: first.mtimeMs,
      });
      expect(text(await f.ws.readFile(path))).toBe('two');
    });

    it('L08 §5.7: measureTree counts ignored and hidden regular bytes without following links, and honors cancellation', async () => {
      const dir = join(f.root, 'package');
      await f.files.mkdir(join(dir, '.hidden'), { recursive: true });
      await f.files.writeFile(join(dir, '.gitignore'), 'bundle\n');
      await f.files.writeFile(join(dir, 'bundle'), 'é');
      await f.files.writeFile(join(dir, '.hidden', 'body'), 'one');
      await f.files.writeFile(join(f.outside, 'other.txt'), 'outside');
      await f.files.symlink(join(f.outside, 'other.txt'), join(dir, 'other.txt'));
      const signal = new AbortController();
      expect(await f.ws.measureTree(dir, signal.signal)).toBe(12);
      signal.abort();
      expect(await codeOf(f.ws.measureTree(dir, signal.signal))).toBe('rpc.cancelled');
      await expect(f.ws.measureTree(f.outside, new AbortController().signal)).rejects.toMatchObject(
        { code: expect.stringMatching(/^guardrail\./) },
      );
    });

    it('a final symlink is never followed: read and write fail guardrail.scope_race', async () => {
      await f.files.writeFile(join(f.outside, 'secret.txt'), 'outside');
      await f.files.symlink(join(f.outside, 'secret.txt'), join(f.root, 'link.txt'));
      expect(await codeOf(f.ws.readFile(join(f.root, 'link.txt')))).toBe('guardrail.scope_race');
      expect(await codeOf(f.ws.writeFileAtomic(join(f.root, 'link.txt'), bytes('x'), {}))).toBe(
        'guardrail.scope_race',
      );
      expect(await f.files.readFile(join(f.outside, 'secret.txt'), 'utf8')).toBe('outside');
    });

    it('a parent swapped for a link out of scope is refused before any write', async () => {
      await f.files.mkdir(join(f.root, 'sub'));
      await f.files.rm(join(f.root, 'sub'), { recursive: true });
      await f.files.symlink(f.outside, join(f.root, 'sub'));
      expect(await codeOf(f.ws.writeFileAtomic(join(f.root, 'sub', 'x'), bytes('x'), {}))).toBe(
        'guardrail.scope_race',
      );
      expect(await f.files.readdir(f.outside)).toEqual([]);
    });

    it('denylisted, out-of-scope and .git targets are refused', async () => {
      await f.files.writeFile(join(f.denied, 'id_ed25519'), 'key');
      expect(await codeOf(f.ws.readFile(join(f.denied, 'id_ed25519')))).toBe(
        'guardrail.denylisted_path',
      );
      expect(await codeOf(f.ws.writeFileAtomic(join(f.outside, 'x'), bytes('x'), {}))).toBe(
        'guardrail.outside_scope',
      );
      await f.files.mkdir(join(f.root, '.git'));
      expect(
        await codeOf(f.ws.writeFileAtomic(join(f.root, '.git', 'config'), bytes('x'), {})),
      ).toBe('guardrail.denied');
      expect(await codeOf(f.ws.writeFileAtomic(join(f.root, '.git'), bytes('x'), {}))).toBe(
        'guardrail.denied',
      );
      expect(await codeOf(f.ws.moveToTrash(join(f.root, '.git'), 'run_x'))).toBe(
        'guardrail.denied',
      );
    });

    it('a target with another hard link is replaced by rename; the other link keeps its content', async () => {
      const a = join(f.root, 'a.txt');
      await f.files.writeFile(a, 'original');
      await f.files.link(a, join(f.outside, 'b.txt'));
      await f.ws.writeFileAtomic(a, bytes('new'), {});
      expect(await f.files.readFile(join(f.outside, 'b.txt'), 'utf8')).toBe('original');
      expect(await f.files.readFile(a, 'utf8')).toBe('new');
    });

    it('mkdir creates missing components one at a time', async () => {
      await f.ws.mkdir(join(f.root, 'x', 'y', 'z'));
      expect((await f.ws.lstat(join(f.root, 'x', 'y', 'z')))?.kind).toBe('dir');
      expect(await codeOf(f.ws.mkdir(join(f.outside, 'q')))).toBe('guardrail.outside_scope');
    });

    it('listDir lists with lstat, honours depth, hidden, .gitignore and cursors', async () => {
      await f.files.mkdir(join(f.root, 'src', 'deep'), { recursive: true });
      await f.files.writeFile(join(f.root, 'src', 'a.ts'), 'a');
      await f.files.writeFile(join(f.root, 'src', 'deep', 'b.ts'), 'b');
      await f.files.writeFile(join(f.root, '.hidden'), 'h');
      await f.files.writeFile(join(f.root, '.gitignore'), 'build/\n*.log\n');
      await f.files.mkdir(join(f.root, 'build'));
      await f.files.writeFile(join(f.root, 'x.log'), 'l');
      await f.files.symlink(f.outside, join(f.root, 'out'));
      const one = await f.ws.listDir(f.root, { depth: 1, hidden: false, limit: 100 });
      expect(one.items.map((e) => e.name)).toEqual(['out', 'src']);
      expect(one.items.find((e) => e.name === 'out')?.kind).toBe('symlink');
      const deep = await f.ws.listDir(f.root, { depth: 3, hidden: true, limit: 100 });
      expect(deep.items.map((e) => e.name)).toContain('src/deep/b.ts');
      expect(deep.items.map((e) => e.name)).toContain('.hidden');
      const page = await f.ws.listDir(f.root, { depth: 3, hidden: true, limit: 2 });
      expect(page.items).toHaveLength(2);
      expect(page.truncated).toBe(true);
      const rest = await f.ws.listDir(f.root, {
        depth: 3,
        hidden: true,
        limit: 100,
        cursor: page.nextCursor ?? '',
      });
      expect(rest.items[0]?.name).toBe(deep.items[2]?.name);
    });

    it('frozen members read, write and trash work for rewind', async () => {
      const path = join(f.root, 'r.txt');
      const sha = await f.ws.write(path, bytes('rewind'), 0o600);
      expect(sha).toBe(sha256Hex(bytes('rewind')));
      const file = await f.ws.read(path);
      expect(file?.sha256).toBe(sha);
      // Windows keeps only the read-only bit: a writable file reads back as 0o666 (Node's mapping).
      expect(file?.mode).toBe(f.ws.platform === 'win32' ? 0o666 : 0o600);
      expect(await f.ws.read(join(f.root, 'none'))).toBeNull();
      await f.ws.trash(path);
      expect(await f.ws.read(path)).toBeNull();
    });

    moreWorkspaceCases(() => f);
  });
}

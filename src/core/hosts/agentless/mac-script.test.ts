import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import type { HostFence } from '../ports';
import { launchBoxed, type Launch } from './launch';

type Term = string | Term[];
/** The rules of a profile. Its language is the one of Lisp. */
function parse(profile: string): Term[] {
  const stack: Term[][] = [[]];
  for (const [token] of profile.matchAll(/#?"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+/g)) {
    const top = stack.at(-1);
    if (token === '(') stack.push([]);
    else if (token === ')') {
      const done = stack.pop();
      if (done) stack.at(-1)?.push(done);
    } else top?.push(token);
  }
  expect(stack).toHaveLength(1);
  return stack[0] ?? [];
}

/** What a profile says to one access: the last rule that fits counts, as on a Mac. */
function says(profile: string, operation: string, path: string, folder = false): string {
  const text = (value: Term | undefined) => String(value).replace(/^#?"|"$/g, '');
  const fits = (filter: Term): boolean => {
    const [kind, value] = filter;
    const name = text(value).replace(/\\(.)/g, '$1');
    if (kind === 'literal') return path === name;
    if (kind === 'subpath') return path === name || path.startsWith(`${name}/`);
    if (kind === 'regex') return new RegExp(text(value)).test(path);
    if (kind === 'vnode-type') return folder;
    return false;
  };
  let answer = 'deny';
  for (const rule of parse(profile)) {
    const [action, ...rest] = rule;
    if (action !== 'allow' && action !== 'deny') continue;
    const words = rest.filter((term) => typeof term === 'string');
    const filters = rest.filter((term) => typeof term !== 'string');
    const named = words.some(
      (word) =>
        word === operation || (word.endsWith('*') && operation.startsWith(word.slice(0, -1))),
    );
    if (named && (filters.length === 0 || filters.some(fits))) answer = action;
  }
  return answer;
}

/** The part of a Mac that decides nothing: it keeps the profile and runs the command. */
const TOOL = `#!/bin/sh
[ "$1" = -f ] && [ -s "$2" ] || exit 65
shift 2
exec "$@"
`;

describe.skipIf(process.platform === 'win32')('the profile of a Mac host (L24b §5.7)', () => {
  let dir: ReturnType<typeof tempDir>;
  let home: string;
  let work: string;
  let fence: HostFence;
  beforeEach(() => {
    dir = tempDir('koda-seatbelt-');
    home = realpathSync(dir.path);
    work = join(home, 'work "1" \\ & co');
    for (const path of [work, join(home, '.koda/run'), join(home, '.koda/runtime')])
      mkdirSync(path, { recursive: true });
    fence = {
      read: ['/usr'],
      write: [work],
      denied: [join(home, '.koda'), join(home, '.ssh'), join(work, 'deep/keys')],
      kept: [join(home, '.koda/runtime')],
    };
    writeFileSync(join(home, 'tool'), TOOL);
    chmodSync(join(home, 'tool'), 0o755);
  });
  afterEach(() => dir.cleanup());

  const file = (path: string, content = 'x') => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const box = () => join(home, '.koda/run/prc_1.box');
  function run(script: string, more: Partial<Launch> = {}) {
    const argv = ['/bin/sh', '-c', script];
    const launch = launchBoxed({
      ...{ os: 'darwin', argv, cwd: work, fence, box: box(), way: 'none' },
      ...more,
    });
    const [program = '', ...args] = launch.map((part) =>
      part.replace('/usr/bin/sandbox-exec', join(home, 'tool')),
    );
    const done = spawnSync(program, args, { cwd: work, encoding: 'utf8', timeout: 20_000 });
    const profile = join(box(), 'profile');
    return {
      ...{ code: done.status, out: done.stdout, err: done.stderr },
      profile: existsSync(profile) ? readFileSync(profile, 'utf8') : '',
    };
  }

  it('opens the folders of the run, the system and nothing else', () => {
    const { code, out, profile } = run('echo said; exit 6');
    expect([code, out]).toEqual([6, 'said\n']);
    const read = (path: string) => says(profile, 'file-read-data', path);
    const write = (path: string) => says(profile, 'file-write-create', path);
    expect([read('/usr/bin/env'), write('/usr/bin/env')]).toEqual(['allow', 'deny']);
    expect([read(join(work, 'a')), write(join(work, 'a'))]).toEqual(['allow', 'allow']);
    expect([read(join(home, 'other')), write(join(home, 'other'))]).toEqual(['deny', 'deny']);
    expect(read(`${work}2/a`)).toBe('deny');
    expect(read('/dev/urandom')).toBe('allow');
    expect(says(profile, 'file-write-data', '/dev/null')).toBe('allow');
    expect(says(profile, 'network-outbound', '')).toBe('deny');
  });

  it('L09 AC 81: closes the files of Koda and what is denied, and keeps its runtimes', () => {
    const { profile } = run('exit 0');
    const read = (path: string) => says(profile, 'file-read-data', path);
    expect(read(join(home, '.koda/n/cli/token'))).toBe('deny');
    expect(read(join(home, '.koda/runtime/node/bin/node'))).toBe('allow');
    expect(says(profile, 'file-write-data', join(home, '.koda/runtime/node'))).toBe('deny');
    // A program finds out where its own folder is, and nothing about the files beside it.
    expect(says(profile, 'file-read-metadata', join(home, '.koda'), true)).toBe('allow');
    expect(says(profile, 'file-read-metadata', join(home, '.koda/n'), true)).toBe('deny');
    expect(read(join(work, 'deep/keys/a'))).toBe('deny');
    expect(says(profile, 'file-write-unlink', join(work, 'deep/keys'))).toBe('deny');
    expect(says(profile, 'file-write-unlink', join(work, 'deep'))).toBe('deny');
    expect(says(profile, 'file-write-unlink', join(work, 'other'))).toBe('allow');
  });

  it('R5345: closes the other names of a denied file, and holds the ways to it', () => {
    file(join(work, 'deep/keys/a'));
    mkdirSync(join(work, 'sub'));
    linkSync(join(work, 'deep/keys/a'), join(work, 'sub/again'));
    symlinkSync('deep', join(work, 'link'));
    const denied = [...fence.denied, join(work, 'link/keys'), join(work, 'none/keys')];
    const { profile } = run('exit 0', { fence: { ...fence, denied } });
    expect(says(profile, 'file-read-data', join(work, 'sub/again'))).toBe('deny');
    expect(says(profile, 'file-write-data', join(work, 'sub/again'))).toBe('deny');
    expect(says(profile, 'file-read-data', join(work, 'sub/other'))).toBe('allow');
    // A rule knows a path and not the file, so nothing on the way may get another name.
    for (const name of ['deep', 'link', 'none', 'sub', 'sub/again'])
      expect(says(profile, 'file-write-unlink', join(work, name)), name).toBe('deny');
    expect(says(profile, 'file-write-unlink', join(work, 'sub/other'))).toBe('allow');
  });

  it('L09 AC 35: holds what Git reads its commands from', () => {
    const git = join(work, 'sub/.git');
    for (const name of ['HEAD', 'config', 'hooks/pre-commit', 'objects/a']) file(join(git, name));
    linkSync(join(git, 'config'), join(work, 'alias'));
    mkdirSync(join(work, 'linked'));
    symlinkSync(dirname(file(join(work, 'apart/config'))), join(work, 'linked/.git'));
    const { profile } = run('exit 0');
    const write = (path: string) => says(profile, 'file-write-data', path);
    const move = (path: string) => says(profile, 'file-write-unlink', path);
    for (const name of ['config', 'hooks/pre-commit', 'hooks', 'info/exclude', 'commondir'])
      expect(write(join(git, name)), name).toBe('deny');
    expect(write(join(work, 'alias'))).toBe('deny');
    expect(write(join(work, 'apart/config'))).toBe('deny');
    expect(write(join(git, 'objects/b'))).toBe('allow');
    expect(says(profile, 'file-write-create', join(git, 'config.worktree'))).toBe('deny');
    for (const path of [git, join(work, 'sub'), work, join(work, 'linked/.git')])
      expect(move(path), path).toBe('deny');
    expect(move(join(git, 'index.lock'))).toBe('allow');
  });

  it('L24b AC 21: lets a command reach one port, or the network when a person said so', () => {
    expect(run('exit 0', { way: { port: 4711 } }).profile).toContain(
      '(allow network-outbound (remote ip "localhost:4711"))',
    );
    const open = run('exit 0', { way: 'host' }).profile;
    expect(says(open, 'network-outbound', '')).toBe('allow');
    expect(run('exit 0').profile).not.toContain('network');
  });

  it('gives a terminal its devices', () => {
    const plain = run('exit 0').profile;
    const terminal = run('exit 0', { terminal: true }).profile;
    expect(says(plain, 'file-write-data', '/dev/ttys004')).toBe('deny');
    expect(says(terminal, 'file-write-data', '/dev/ttys004')).toBe('allow');
  });

  it('puts aside what a command made, like on every host', () => {
    const { code } = run('mkdir -p new/.git; echo "[filter x]" > new/.git/config; exit 2');
    expect(code).toBe(2);
    expect(existsSync(join(work, 'new/.git/config'))).toBe(false);
  });

  it('does not start a command when the system takes no profile', () => {
    writeFileSync(join(home, 'tool'), '#!/bin/sh\nexit 65\n');
    expect(run('echo ran')).toMatchObject({ code: 125, out: '' });
    expect(existsSync(join(box(), 'refused'))).toBe(true);
    expect(existsSync(join(box(), 'failed'))).toBe(true);
  });
});

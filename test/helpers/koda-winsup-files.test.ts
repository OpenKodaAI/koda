import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { run, windows } from './program';
import { askFiles, connect, folder } from './winsup';

const native = process.platform === 'win32';

describe.skipIf(!windows)('koda-winsup fs', { timeout: 60_000 }, () => {
  it('answers each line in order and goes on after a refusal', async () => {
    const dir = folder();
    writeFileSync(dir.inside('Name.txt'), 'four');
    const { code, answers } = await askFiles(
      { op: 'lstat', path: dir.there('Name.txt') },
      { op: 'lstat', path: dir.there('none') },
      { op: 'other' },
      { op: 'lstat', path: dir.there() },
    );
    expect(code).toBe(0);
    expect(answers).toMatchObject([
      { kind: 'file', size: 4, links: 1, target: null },
      { error: 'not_found' },
      { error: 'request' },
      { kind: 'dir' },
    ]);
  });

  it('refuses a path that means something else than it says', async () => {
    const dir = folder();
    const paths = [
      'relative.txt',
      'C:relative.txt',
      '\\\\?\\C:\\Windows',
      '\\\\.\\pipe\\x',
      '\\\\server',
      ...['..\\x', '.\\x', 'a\\\\b', 'x:stream', 'nul', 'NUL.txt', 'com1', 'LPT¹.log', 'con .txt'],
      ...['dot.', 'space ', 'a?b', 'a*b', 'a<b', 'x\u0001y'],
    ].map((path, index) => (index < 5 ? path : dir.there() + '\\' + path));
    const { answers } = await askFiles(...paths.map((path) => ({ op: 'realpath', path })));
    expect(answers.map((answer) => answer.error)).toEqual(paths.map(() => 'path'));
  });

  it('takes both slashes and long paths', async () => {
    const dir = folder(...Array.from({ length: 6 }, (_, i) => String(i).repeat(60)));
    writeFileSync(dir.inside('x'), '');
    const path = dir.there('x').replaceAll('\\', '/');
    const { answers } = await askFiles({ op: 'realpath', path }, { op: 'lstat', path });
    // Wine has no real path of more than 260 characters.
    if (native)
      expect(answers[0]).toHaveProperty('path', expect.stringMatching(/^[A-Z]:\\.*0\\1.*\\x$/));
    expect(answers[1]).toMatchObject({ kind: 'file' });
  });

  it('replaces a file with rename and never with move or copy', async () => {
    const dir = folder();
    for (const name of ['new', 'old', 'other']) writeFileSync(dir.inside(name), name);
    const [from, to] = [dir.there('new'), dir.there('old')];
    const { answers } = await askFiles(
      { op: 'move', from, to },
      { op: 'copy', from, to },
      { op: 'rename', from, to },
      { op: 'rename', from, to },
    );
    expect(answers).toMatchObject([
      { error: 'exists' },
      { error: 'exists' },
      { count: 1 },
      { error: 'not_found' },
    ]);
    expect(readFileSync(dir.inside('old'), 'utf8')).toBe('new');
    expect(readdirSync(dir.here).sort()).toEqual(['old', 'other']);
  });

  it('copies and moves a whole folder and says how much', async () => {
    const dir = folder();
    mkdirSync(dir.inside('a/b/c'), { recursive: true });
    for (const name of ['a/1', 'a/b/2', 'a/b/c/3']) writeFileSync(dir.inside(name), name);
    const { answers } = await askFiles(
      { op: 'copy', from: dir.there('a'), to: dir.there('copy') },
      { op: 'copy', from: dir.there('a'), to: dir.there('a', 'b', 'again') },
      { op: 'copy', from: dir.there('a'), to: dir.there('missing', 'a') },
      { op: 'move', from: dir.there('a'), to: dir.there('moved') },
    );
    expect(answers).toMatchObject([
      { count: 6 },
      { error: 'system' },
      { error: 'not_found' },
      { count: 1 },
    ]);
    expect(readFileSync(dir.inside('copy/b/c/3'), 'utf8')).toBe('a/b/c/3');
    expect(readFileSync(dir.inside('moved/b/2'), 'utf8')).toBe('a/b/2');
    expect(readdirSync(dir.here).sort()).toEqual(['copy', 'moved']);
  });

  it('makes a folder for this user', async () => {
    const dir = folder();
    writeFileSync(dir.inside('file'), '');
    const { answers } = await askFiles(
      { op: 'secure-dir', path: dir.there('own') },
      { op: 'secure-dir', path: dir.there('own') },
      { op: 'secure-dir', path: dir.there('file') },
    );
    expect(answers).toMatchObject([{ count: 1 }, { count: 1 }, { error: 'system' }]);
  });

  it.skipIf(!native)(
    'sees a link as a link, follows it only for the real path and copies it as one',
    async () => {
      const { symlinkSync, lstatSync, readlinkSync } = await import('node:fs');
      const dir = folder();
      mkdirSync(dir.inside('real'));
      writeFileSync(dir.inside('real/kept'), 'kept');
      symlinkSync(dir.inside('real'), dir.inside('junction'), 'junction');
      mkdirSync(dir.inside('tree'));
      symlinkSync(dir.inside('real'), dir.inside('tree/junction'), 'junction');
      const { answers } = await askFiles(
        { op: 'lstat', path: dir.there('junction') },
        { op: 'realpath', path: dir.there('junction', 'kept') },
        { op: 'copy', from: dir.there('tree'), to: dir.there('tree2') },
        { op: 'secure-dir', path: dir.there('junction') },
      );
      expect(answers[0]).toMatchObject({ kind: 'symlink' });
      expect(String(answers[0]?.target).toLowerCase()).toContain('real');
      expect(answers[1]).toHaveProperty('path', expect.stringMatching(/real\\kept$/));
      expect(answers[2]).toMatchObject({ count: 2 });
      expect(answers[3]).toHaveProperty('error');
      expect(lstatSync(dir.inside('tree2/junction')).isSymbolicLink()).toBe(true);
      expect(readlinkSync(dir.inside('tree2/junction')).toLowerCase()).toContain('real');
      // Removing a tree takes the link and leaves what it leads to.
      rmSync(dir.inside('tree2'), { recursive: true });
      expect(readFileSync(dir.inside('real/kept'), 'utf8')).toBe('kept');
    },
  );
});

describe.skipIf(!windows)('koda-winsup watch', { timeout: 60_000 }, () => {
  it('says what changes in each folder until the connection ends', async () => {
    const dir = folder();
    for (const name of ['one/sub', 'two']) mkdirSync(dir.inside(name), { recursive: true });
    const child = connect(['watch'], { roots: [dir.there('one'), dir.there('two')] });
    await child.shows('{"ready":true}');
    // Wine watches the folder itself and nothing below it.
    if (native) {
      writeFileSync(dir.inside('one/sub/file'), 'x');
      await child.shows('["add","sub\\\\file"]');
    }
    writeFileSync(dir.inside('two/other'), 'x');
    await child.shows('"root":1,"changes":[["add","other"]');
    rmSync(dir.inside('two/other'));
    await child.shows('["remove","other"]');
    child.hangUp();
    expect((await child.end).code).toBe(0);
  });

  it('refuses a folder that is not there', async () => {
    const dir = folder();
    const child = connect(['watch'], { roots: [dir.there(), dir.there('none')] });
    expect((await child.end).code).toBe(1);
    expect(child.out()).toContain('not_found');
  });
});

describe.skipIf(!windows)('koda-winsup ports', { timeout: 60_000 }, () => {
  it('names the programs that listen', async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    const { code, out } = await run('koda-winsup', ['ports'], '');
    server.close();
    expect(code).toBe(0);
    const { sockets, parents } = JSON.parse(out) as { sockets: object[]; parents: number[][] };
    const port = address !== null && typeof address === 'object' ? address.port : 0;
    // Wine knows the sockets of this machine and not whose they are.
    expect(sockets).toContainEqual({
      address: '127.0.0.1',
      port,
      pid: native ? process.pid : expect.any(Number),
    });
    expect(parents.length).toBeGreaterThan(0);
  });
});

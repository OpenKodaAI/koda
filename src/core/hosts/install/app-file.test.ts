import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashApp, packApp, readApp, unpackApp, type AppFile } from './app-file';

const PROGRAM = 'Contents/MacOS/koda-desk';
const app = (): AppFile[] => [
  { path: PROGRAM, runs: true, body: Buffer.from('\0program\n') },
  { path: 'Contents/Info.plist', runs: false, body: Buffer.from('<plist/>\n') },
  { path: 'Contents/_CodeSignature/CodeResources', runs: false, body: Buffer.alloc(0) },
];
/** As a build that was tampered with would write it. */
const raw = (...files: [head: string, body: string][]) =>
  Buffer.from(files.map(([head, body]) => `${head}\n${body}`).join(''));

describe('an app of macOS as one file (L29 §5.2)', () => {
  it('L29 AC 25: is the same bytes in every order and comes back whole', () => {
    const packed = packApp(app());
    expect(packed).toEqual(packApp(app().reverse()));
    expect(packed?.toString()).toBe(
      '644 9 Contents/Info.plist\n<plist/>\n' +
        `755 9 ${PROGRAM}\n\0program\n` +
        '644 0 Contents/_CodeSignature/CodeResources\n',
    );
    const back = unpackApp(packed ?? Buffer.alloc(0));
    expect(back).toHaveLength(3);
    expect(back).toEqual(expect.arrayContaining(app()));
  });

  it.each([
    '../koda-desk',
    'Contents/../../koda-desk',
    '/Contents/x',
    'Contents//x',
    'Contents/',
    '.hidden',
    'Contents/.DS_Store',
    '-rf',
    'Contents/$(id)',
    "Contents/it's",
    'Contents/a\\b',
    'Contents/é',
    'Contents/a\rb',
    'x'.repeat(201),
  ])('L29 AC 25: refuses the name %j on both sides', (path) => {
    expect(packApp([{ path, runs: false, body: Buffer.from('x') }])).toBeUndefined();
    expect(unpackApp(raw([`644 1 ${path}`, 'x']))).toBeUndefined();
  });

  it.each([
    ['nothing', raw()],
    ['no line', Buffer.from('755 1 a')],
    ['another mode', raw(['777 1 a', 'x'])],
    ['a link', raw(['120000 1 a', 'x'])],
    ['a size below nothing', raw(['644 -1 a', 'x'])],
    ['a size in another form', raw(['644 01 a', 'x'])],
    ['a size over the end', raw(['644 2 a', 'x'])],
    ['a size before the end', raw(['644 1 a', 'xy'])],
    ['another order', raw(['644 1 b', 'x'], ['644 1 a', 'x'])],
    ['one name twice', raw(['644 1 a', 'x'], ['644 1 a', 'y'])],
    ['a file that is a folder too', raw(['644 1 a', 'x'], ['644 1 a/b', 'x'])],
  ])('L29 AC 25: refuses %s', (_, bytes) => {
    expect(unpackApp(bytes)).toBeUndefined();
  });
});

describe.skipIf(process.platform === 'win32')('an app of macOS as a folder', () => {
  let dir: string;
  const write = ({ path, runs, body }: AppFile) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    chmodSync(join(dir, path), runs ? 0o755 : 0o644);
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'Koda Desk.app-'));
    app().forEach(write);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('L29 AC 25: gets another hash when a file changes, comes, goes or may not run', async () => {
    const before = await hashApp(dir);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    const seen = new Set([before]);
    const changes: [string, () => void, () => void][] = [];
    const [program] = app();
    if (!program) throw new Error('there is a program');
    changes.push(
      [
        'changed',
        () => write({ ...program, body: Buffer.from('\0Program\n') }),
        () => write(program),
      ],
      ['added', () => writeFileSync(join(dir, 'more'), ''), () => rmSync(join(dir, 'more'))],
      ['removed', () => rmSync(join(dir, PROGRAM)), () => write(program)],
      ['mode', () => write({ ...program, runs: false }), () => write(program)],
    );
    for (const [name, change, back] of changes) {
      change();
      const after = await hashApp(dir);
      expect(after, name).toMatch(/^[0-9a-f]{64}$/);
      seen.add(after);
      back();
      expect(await hashApp(dir), name).toBe(before);
    }
    expect(seen.size).toBe(changes.length + 1);
  });

  it('L29 AC 25: has no hash with a link, and none when it is one', async () => {
    symlinkSync('MacOS/koda-desk', join(dir, 'Contents/koda-desk'));
    expect(await readApp(dir)).toBeUndefined();
    rmSync(join(dir, 'Contents/koda-desk'));
    symlinkSync(dir, dir + '-link');
    expect(await hashApp(dir + '-link')).toBeUndefined();
    rmSync(dir + '-link');
    symlinkSync('/etc', join(dir, 'Contents/more'));
    expect(await hashApp(dir)).toBeUndefined();
    expect(await hashApp(join(dir, 'nothing'))).toBeUndefined();
  });
});

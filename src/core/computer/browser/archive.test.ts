import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { openZipEntry, readZipDirectory, writeZip, type ZipSource } from '../../storage';
import { unpackArchive } from './archive';

const LINK = 0o120777;
const link = (name: string, target: string): ZipSource => ({
  name,
  bytes: Buffer.from(target),
  mode: LINK,
});
const file = (name: string, text = name): ZipSource => ({ name, bytes: Buffer.from(text) });

let t: ReturnType<typeof tempDir>;
let folder: string;
beforeEach(() => {
  t = tempDir();
  folder = join(t.path, 'engine');
});
afterEach(() => t.cleanup());

const zip = { list: readZipDirectory, open: openZipEntry };

async function unpack(
  entries: readonly ZipSource[],
  over: Partial<Parameters<typeof unpackArchive>[0]> = {},
) {
  const archive = join(t.path, 'a.zip');
  rmSync(archive, { force: true });
  await writeZip(archive, entries);
  const { signal } = new AbortController();
  await unpackArchive({ zip, archive, folder, platform: 'linux', signal, ...over });
}

/** The parts of a macOS framework that need links. */
const BUNDLE = [
  file('App/F.framework/Versions/153/Resources/a.pak'),
  { ...file('App/F.framework/Versions/153/F'), mode: 0o100755 },
  link('App/F.framework/Versions/Current', '153'),
  link('App/F.framework/Resources', 'Versions/Current/Resources'),
  link('App/F.framework/F', 'Versions/Current/F'),
];

describe('unpackArchive (L23 §5.1)', () => {
  it('writes files and keeps only the right to run them', async () => {
    await unpack([
      { name: 'chrome-linux64/', mode: 0o040755 },
      { ...file('chrome-linux64/chrome', 'run'), mode: 0o104755 },
      file('chrome-linux64/locales/en.pak', 'text'),
    ]);
    expect(readFileSync(join(folder, 'chrome-linux64/locales/en.pak'), 'utf8')).toBe('text');
    // Windows has no such rights.
    if (process.platform === 'win32') return;
    expect(statSync(join(folder, 'chrome-linux64/chrome')).mode & 0o7777).toBe(0o755);
    expect(statSync(join(folder, 'chrome-linux64/locales/en.pak')).mode & 0o7777).toBe(0o644);
  });

  it.each([
    ['an absolute name', ['/etc/x']],
    ['a name with ..', ['a/../../x']],
    ['a name with a backslash', ['a\\..\\x']],
    ['a drive', ['C:/x']],
    ['an empty part', ['a//x']],
    ['a control character', ['a\nb']],
    ['a dot at the end', ['a./x']],
    ['one name twice', ['a/x', 'a/x']],
    ['two names that differ in case', ['a/x', 'A/X']],
    ['two folders that differ in case', ['a/x', 'A/y']],
    ['a path through a file', ['a', 'a/x']],
  ])('refuses %s and writes nothing', async (_title, names) => {
    await expect(unpack(names.map((name) => file(name)))).rejects.toThrow();
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(t.path, 'x'))).toBe(false);
  });

  it.each([
    ['a link', 'linux' as const, LINK],
    ['a link', 'win32' as const, LINK],
    ['a device', 'darwin' as const, 0o020666],
    ['a pipe', 'darwin' as const, 0o010666],
  ])('refuses %s in an archive for %s', async (_title, platform, mode) => {
    await expect(
      unpack([file('real'), { name: 'x', bytes: Buffer.from('real'), mode }], { platform }),
    ).rejects.toThrow();
    expect(existsSync(folder)).toBe(false);
  });

  it('refuses more entries or more bytes than the limits', async () => {
    const two = [file('a', '12345'), file('b', '12345')];
    await expect(unpack(two, { limits: { entries: 1, bytes: 100 } })).rejects.toThrow('count');
    await expect(
      unpackArchive({
        zip,
        archive: join(t.path, 'a.zip'),
        folder,
        platform: 'linux',
        signal: new AbortController().signal,
        limits: { entries: 5, bytes: 9 },
      }),
    ).rejects.toThrow('size');
    expect(existsSync(folder)).toBe(false);
  });

  it('stops when it is cancelled', async () => {
    await expect(unpack([file('a')], { signal: AbortSignal.abort() })).rejects.toThrow();
  });

  it('makes the links of a macOS bundle last, also one through another', async () => {
    await unpack(BUNDLE, { platform: 'darwin' });
    const framework = join(folder, 'App/F.framework');
    expect(readlinkSync(join(framework, 'Resources')).replaceAll('\\', '/')).toBe(
      'Versions/Current/Resources',
    );
    expect(readFileSync(join(framework, 'Resources/a.pak'), 'utf8')).toContain('a.pak');
    expect(lstatSync(join(framework, 'Versions/Current')).isSymbolicLink()).toBe(true);
  });

  const chain = (length: number) => [
    file('real'),
    ...Array.from({ length }, (_, i) => link(`l${i}`, i === 0 ? 'real' : `l${i - 1}`)),
  ];
  it('follows eight links and refuses nine', async () => {
    await unpack(chain(8), { platform: 'darwin' });
    folder = join(t.path, 'second');
    await expect(
      unpack(
        chain(9).map((e) => ({ ...e })),
        { platform: 'darwin' },
      ),
    ).rejects.toThrow();
  });

  it.each([
    ['an absolute target', [link('a/l', '/etc/passwd')]],
    ['a target outside', [link('a/l', '../../x')]],
    ['a target outside through a link', [file('a/b/x'), link('d', 'a/b'), link('l', 'd/../../..')]],
    ['the folder itself', [link('a/l', '..')]],
    ['a target that is no entry', [link('a/l', 'nothing')]],
    ['a loop', [link('a', 'b'), link('b', 'a')]],
    ['an empty target', [link('l', '')]],
    ['a NUL', [file('x'), link('l', 'x\0y')]],
    ['a backslash', [file('x'), link('l', '.\\x')]],
    ['a long target', [file('x'), link('l', `${'./'.repeat(600)}x`)]],
    ['bytes that are no text', [{ name: 'l', bytes: Buffer.from([0xff, 0xfe]), mode: LINK }]],
    ['a file below a link', [file('a/x'), link('l', 'a'), file('l/y')]],
    ['a file below a link in another case', [file('a/x'), link('l', 'a'), file('L/y')]],
    ['a link below a link', [file('a/x'), link('l', 'a'), link('l/y', 'x')]],
  ])('refuses %s for macOS and writes nothing', async (_title, entries) => {
    await expect(unpack(entries, { platform: 'darwin' })).rejects.toThrow();
    expect(existsSync(folder)).toBe(false);
  });
});

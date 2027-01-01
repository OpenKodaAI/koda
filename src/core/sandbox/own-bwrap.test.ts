import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../kernel/testing';
import { ownBwrap } from './own-bwrap';

/** A system with a `bwrap` in its second folder, and a folder of Koda. */
function system() {
  const root = tempDir('koda-own-bwrap-');
  onTestFinished(root.cleanup);
  const [none, bin, folder] = ['none', 'bin', 'data/sandbox'].map((name) => join(root.path, name));
  if (!none || !bin || !folder) throw new Error('three folders');
  mkdirSync(none);
  mkdirSync(bin);
  const program = join(bin, 'bwrap');
  writeFileSync(program, 'one', { mode: 0o755 });
  let count = 0;
  const own = (path = `relative:${none}:${bin}`) =>
    ownBwrap({ path, folder, id: () => String((count += 1)) });
  return { none, program, folder, own };
}

it.skipIf(process.platform === 'win32')(
  'R5671: the copy is the program of the system, belongs to the person, and follows an update',
  async () => {
    const { program, folder, own } = system();
    const path = join(folder, 'bwrap');
    expect(await own()).toBe(path);
    expect(readFileSync(path, 'utf8')).toBe('one');
    expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    const first = statSync(path).ino;
    expect(await own()).toBe(path);
    expect(statSync(path).ino).toBe(first);

    writeFileSync(program, 'two');
    expect(await own()).toBe(path);
    expect(readFileSync(path, 'utf8')).toBe('two');
    // Something changed the copy, or took away that it can run.
    writeFileSync(path, 'mine');
    await own();
    expect(readFileSync(path, 'utf8')).toBe('two');
    chmodSync(path, 0o600);
    await own();
    expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder)).toEqual(['bwrap']);
  },
);

it.skipIf(process.platform === 'win32')(
  'R5671: without a bubblewrap, or without a place for the copy, there is none',
  async () => {
    const { none, folder, own } = system();
    expect(await own(none)).toBeNull();
    expect(await own('')).toBeNull();
    mkdirSync(join(folder, '..'), { recursive: true });
    writeFileSync(folder, 'a file');
    expect(await own()).toBeNull();
  },
);

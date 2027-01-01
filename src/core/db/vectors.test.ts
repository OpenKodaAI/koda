import Database from 'better-sqlite3';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { getLoadablePath } from 'sqlite-vec';
import { afterEach, expect, it } from 'vitest';
import { enableVectors } from './vectors';

const undo: (() => void)[] = [];
// The last one first: Windows keeps the file of a library as long as a database has it loaded.
afterEach(() =>
  undo
    .splice(0)
    .reverse()
    .forEach((run) => run()),
);
function database() {
  const db = new Database(':memory:');
  undo.push(() => db.close());
  return db;
}

it('L29 AC 2: loads sqlite-vec from outside the archive of a packaged app', () => {
  const app = mkdtempSync(join(tmpdir(), 'koda-vec-'));
  undo.push(() => rmSync(app, { recursive: true, force: true }));
  const file = join('node_modules', 'sqlite-vec', basename(getLoadablePath()));
  const outside = join(app, 'app.asar.unpacked', file);
  mkdirSync(dirname(outside), { recursive: true });
  copyFileSync(getLoadablePath(), outside);
  // The package answers with a path inside the archive, where no file is for the system.
  const db = database();
  expect(enableVectors(db, () => ({ getLoadablePath: () => join(app, 'app.asar', file) }))).toBe(
    true,
  );
  expect(db.prepare('SELECT vec_version()').pluck().get()).toBe('v0.1.9');
});

it('goes on without vectors when the system has no build of the extension', () => {
  const none = () => ({
    getLoadablePath: (): string => {
      throw new Error('Unsupported platform');
    },
  });
  expect(enableVectors(database(), none)).toBe(false);
});

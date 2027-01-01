import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashApp, packApp } from '../../../src/core/hosts/install/app-file';
import { writeApp, withApp } from '../../../src/main/smoke/desk-app';

const app = packApp([
  { path: 'Contents/MacOS/koda-desk', runs: true, body: Buffer.from('\0\n755 1 x\n') },
  { path: 'Contents/Info.plist', runs: false, body: Buffer.from('<plist/>\n') },
]);
if (!app) throw new Error('it is an app');

describe('Koda Desk.app in the smoke run', () => {
  it.skipIf(process.platform === 'win32')(
    'L29 AC 25: comes out of the package as the folder that the installer makes',
    async () => {
      let folder = '';
      const hash = await withApp(app, (path) => {
        folder = dirname(path);
        return hashApp(path);
      });
      expect(hash).toBe(createHash('sha256').update(app).digest('hex'));
      expect(existsSync(folder)).toBe(false);
    },
  );

  it.each([
    ['a name above it', '644 1 ../x\nx', 'no app'],
    ['a name inside that goes up', '644 1 a/../../x\nx', 'no app'],
    ['a name of the whole disk', '644 1 /tmp/x\nx', 'no app'],
    ['a mode of its own', '4755 1 x\nx', 'no app'],
    ['half a file', '644 9 x\nx', 'not whole'],
    ['no line', '644 9 x', 'no app'],
  ])('refuses %s', (_, text, why) => {
    const dir = mkdtempSync(join(tmpdir(), 'koda-app-'));
    try {
      expect(() => writeApp(Buffer.from(text), join(dir, 'a'))).toThrow(why);
      expect(existsSync(join(dir, 'x'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

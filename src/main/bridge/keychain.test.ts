import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { anchorKeychain, KEYCHAIN_FILE, keychainOf, type KeychainAddon } from './keychain';

/** The JavaScript half of `koda-keychain`. The other half: `test/helpers/koda-keychain.test.ts`. */

const failing = (code: unknown): KeychainAddon => {
  const fail = () => {
    throw Object.assign(new Error('the anchor was {"v":1}'), { code });
  };
  return { read: fail, write: fail, remove: fail };
};

function resources(withAddon: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'koda-keychain-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, KEYCHAIN_FILE);
  if (withAddon) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  return { dir, file };
}

it('L03 AC 29 [macos-ci fake]: a refusal of macOS keeps its number and never the text of the item', async () => {
  const keychain = keychainOf(failing('-25308'));
  for (const call of [keychain.read('A'), keychain.write('A', 'x'), keychain.remove('A')])
    await expect(call).rejects.toMatchObject({ code: 'core.internal', detail: 'keychain: -25308' });
  await expect(keychainOf(failing('foreign')).read('A')).rejects.toMatchObject({
    detail: 'keychain: foreign',
  });
  for (const odd of [undefined, 7, 'the anchor was {"v":1}'])
    await expect(keychainOf(failing(odd)).read('A')).rejects.toMatchObject({
      detail: 'keychain: unknown',
    });
});

it('L03 AC 50: only a Mac whose package has the addon keeps the anchor in the Keychain', async () => {
  const items = new Map<string, string>();
  const opened: string[] = [];
  const open = (file: string): KeychainAddon => {
    opened.push(file);
    return {
      read: (id) => items.get(id) ?? null,
      write: (id, anchor) => void items.set(id, anchor),
      remove: (id) => void items.delete(id),
    };
  };
  const { dir, file } = resources(true);
  expect(anchorKeychain(dir, 'linux', open)).toBeUndefined();
  expect(anchorKeychain(resources(false).dir, 'darwin', open)).toBeUndefined();
  expect(opened).toEqual([]);
  const keychain = anchorKeychain(dir, 'darwin', open);
  expect(opened).toEqual([file]);
  await keychain?.write('A', '{"v":1}');
  expect(await keychain?.read('A')).toBe('{"v":1}');
  await keychain?.remove('A');
  expect(await keychain?.read('A')).toBeNull();
});

it('L03 AC 50: an addon that does not load fails every call and never answers "unsupported"', async () => {
  const { dir } = resources(true);
  const broken = anchorKeychain(dir, 'darwin', () => {
    throw Object.assign(new Error('not a mach-o file'), { code: 'ERR_DLOPEN_FAILED' });
  });
  await expect(broken?.read('A')).rejects.toMatchObject({ detail: 'keychain: unknown' });
});

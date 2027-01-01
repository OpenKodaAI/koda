import { mkdirSync, renameSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realTempDir, removeDir } from '../kernel/testing';
import { testKeyWrapper } from '../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { CONFIG_LIMITS } from './project-config';
import { secretsHarness } from './test-harness';

let t: MigratedTestDb;
let secrets: Secrets;
let home: string;
let root: string;
let other: string;
const principal = 'local-desktop' as const;
const digest = '4'.repeat(64);

beforeEach(async () => {
  t = migratedTestDb();
  home = realTempDir('koda-project-review-');
  root = join(home, 'code');
  other = join(home, 'other');
  mkdirSync(root);
  mkdirSync(other);
  secrets = secretsHarness(t, { home, keyWrapper: testKeyWrapper() });
  await secrets.vault.ready();
});
afterEach(() => {
  secrets.close();
  t.close();
  removeDir(home);
});

describe('L03 §5.13 exact project review', () => {
  async function review() {
    const { configHash } = await secrets.projectTrust.preview(root);
    return { configHash, prior: secrets.projectTrust.current(root) };
  }
  it.each(['.koda', '.claude'])(
    'lists %s links without reading outside the project',
    async (dir) => {
      const outside = dir === '.koda' ? other : join(other, 'skills');
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, 'x'), 'before');
      symlinkSync(other, join(root, dir), 'junction');
      const first = await review();
      expect(first.configHash).toBeTruthy();
      writeFileSync(join(outside, 'x'), 'after');
      expect(await review()).toEqual(first);
    },
  );
  it('includes file boundaries even when a file contains a config filename and NUL', async () => {
    writeFileSync(join(root, 'AGENTS.md'), 'one\0CLAUDE.md\0two');
    const first = await review();
    writeFileSync(join(root, 'AGENTS.md'), 'one');
    writeFileSync(join(root, 'CLAUDE.md'), 'two');
    expect((await review()).configHash).not.toBe(first.configHash);
  });
  it('signs a bounded review even across clock ticks and never persists an over-limit digest as complete', async () => {
    const file = join(root, 'AGENTS.md');
    writeFileSync(file, '');
    truncateSync(file, CONFIG_LIMITS.perFileBytes + 1);
    const grant = async () => {
      const input = await review();
      t.clock.advance(2);
      await secrets.projectTrust.sign(root, digest, principal, () => 1, input);
      const stored = t.db.conn
        .prepare('SELECT config_hash FROM trusted_folders WHERE path=?')
        .pluck()
        .get(root);
      expect(stored).not.toBe(`project:v1:${digest}:${input.configHash}`);
      return stored;
    };
    const first = await grant();
    expect(await grant()).not.toBe(first);
    expect(secrets.projectTrust.current(root)).toBe(digest);
  });
  it('preserves a replacement project decision or a later plain grant when removing stale state', async () => {
    const auth = secrets.projectTrust;
    await auth.sign(root, digest, principal, () => 1, await review());
    const replacement = 'b'.repeat(64);
    await auth.sign(root, replacement, principal, () => 2, await review());
    expect(await auth.revoke(root, principal, () => 3, digest)).toBe(3);
    expect(auth.current(root)).toBe(replacement);
    await secrets.api.trustFolder({ path: root }, principal);
    expect(await auth.revoke(root, principal, () => 4, replacement)).toBe(4);
    expect(secrets.folders.isTrusted(root)).toBe(true);
  });
  it('cannot redirect review or removal through a changed project alias', async () => {
    const auth = secrets.projectTrust;
    const approved = await review();
    await auth.sign(root, digest, principal, () => 1, approved);
    await secrets.api.trustFolder({ path: other }, principal);
    renameSync(root, join(home, 'moved'));
    symlinkSync(other, root, 'junction');
    await expect(auth.preview(root)).rejects.toMatchObject({ code: 'code.hash_stale' });
    await auth.revoke(root, principal, () => 1, digest);
    expect(auth.current(root)).toBeUndefined();
    expect(secrets.folders.isTrusted(other)).toBe(true);
  });
  it('fails closed for missing, forbidden and non-directory roots or malformed decisions', async () => {
    const auth = secrets.projectTrust;
    await expect(auth.preview(home)).rejects.toMatchObject({ code: 'folder.forbidden' });
    await expect(auth.preview(join(home, 'missing'))).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    const file = join(home, 'file');
    writeFileSync(file, 'example');
    await expect(auth.preview(file)).rejects.toMatchObject({ code: 'code.hash_stale' });
    await expect(auth.sign(root, 'bad', principal, () => 1, await review())).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    expect(auth.current(root)).toBeUndefined();
  });
});

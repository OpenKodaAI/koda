import { mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KodaError } from '../kernel';
import { realTempDir, removeDir } from '../kernel/testing';
import { testKeyWrapper } from '../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { secretsHarness, type HarnessOptions } from './test-harness';

const P = 'local-desktop' as const;
const PASS = 'correct horse battery staple';

let t: MigratedTestDb;
let s: Secrets | undefined;
let scratch: string;
let home: string;
let project: string;

beforeEach(() => {
  t = migratedTestDb();
  scratch = realTempDir('koda-trust-');
  home = join(scratch, 'home');
  project = join(home, 'code', 'app');
  mkdirSync(join(project, '.claude', 'skills'), { recursive: true });
  writeFileSync(join(project, 'AGENTS.md'), '# rules');
  writeFileSync(join(project, '.mcp.json'), '{}');
});
afterEach(() => {
  s?.close();
  s = undefined;
  t.close();
  removeDir(scratch);
});

function start(options: HarnessOptions = {}): Secrets {
  s = secretsHarness(t, { home, ...options });
  return s;
}

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a KodaError');
}

describe('folder trust (L03 §4.3, §5.13)', () => {
  it('L03 AC 20: trusting /, ~ or the data dir fails folder.forbidden; a missing path fs.not_found', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    // The filesystem root of this machine (`/`, or the drive of the temp dir on Windows).
    const root = parse(scratch).root;
    for (const path of [root, home, `${home}/`, t.dir, join(t.dir, 'blobs')]) {
      if (path !== root) mkdirSync(path, { recursive: true });
      expect((await failure(m.api.trustFolder({ path }, P))).code).toBe('folder.forbidden');
    }
    expect((await failure(m.api.trustFolder({ path: join(home, 'nope') }, P))).code).toBe(
      'fs.not_found',
    );
    expect(t.db.conn.prepare('select count(*) as n from trusted_folders').get()).toEqual({ n: 0 });
  });

  it('L03 AC 20: untrusting a project stops it being trusted at once', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    // The question before it names the same files, and trusts nothing by asking (R5557).
    const asked = await m.folders.configFiles(project);
    expect(asked.sort()).toEqual(['.claude/skills/', '.mcp.json', 'AGENTS.md']);
    expect(m.folders.isTrusted(project)).toBe(false);
    const out = await m.api.trustFolder({ path: `${project}/` }, P);
    expect(out.value.path).toBe(project);
    expect(out.value.configFiles.sort()).toEqual(['.claude/skills/', '.mcp.json', 'AGENTS.md']);
    expect(m.folders.isTrusted(join(project, 'src', 'index.ts'))).toBe(true);
    expect(m.folders.isTrusted(`${project}-other`)).toBe(false);
    const row = t.db.conn.prepare('select mac from trusted_folders').get() as { mac: string };
    expect(row.mac).toMatch(/^vk_[0-9A-Z]+:\d+:/); // signed through the row MAC (M3, L03 §5.14)
    await m.api.untrustFolder({ path: project }, P);
    expect(m.folders.isTrusted(join(project, 'src', 'index.ts'))).toBe(false);
    expect((await m.api.listFolders()).items).toEqual([]);
  });

  it('L03 AC 20: isTrusted resolves .. and links before comparing (review M1 #13)', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    await m.api.trustFolder({ path: project }, P);
    const outside = join(scratch, 'outside');
    mkdirSync(join(outside, 'deep'), { recursive: true });
    // A junction on Windows: a directory link that needs no symlink privilege.
    symlinkSync(outside, join(project, 'link'), 'junction');
    expect(m.folders.isTrusted(join(project, 'src', 'new-file.ts'))).toBe(true);
    expect(m.folders.isTrusted(`${project}/../../.ssh`)).toBe(false);
    expect(m.folders.isTrusted(`${project}/src/../../app-other/x`)).toBe(false);
    expect(m.folders.isTrusted(join(project, 'link'))).toBe(false);
    expect(m.folders.isTrusted(join(project, 'link', 'deep', 'not-yet'))).toBe(false);
    expect(m.folders.isTrusted(`${project}/link/../outside/deep`)).toBe(false);
    expect(m.folders.isTrusted(`${project}/missing/../link/deep`)).toBe(false);
    expect(m.folders.isTrusted('code/app/src')).toBe(false);
  });

  it('L03 §5.13: config files are read within limits; a link is listed, not followed (review M1 #14)', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    const big = join(scratch, 'big.iso');
    writeFileSync(big, '');
    truncateSync(big, 20 * 1024 * 1024); // sparse
    symlinkSync(big, join(project, 'CLAUDE.md'));
    writeFileSync(join(project, 'AGENTS.md'), Buffer.alloc(2 * 1024 * 1024, 0x61));
    // A link to an endless device inside a config folder is listed, never read.
    if (process.platform !== 'win32') symlinkSync('/dev/zero', join(project, '.claude/skills/z'));
    const hash = () =>
      (t.db.conn.prepare('select config_hash from trusted_folders').pluck().get() as string) ?? '';
    const first = await m.api.trustFolder({ path: project }, P);
    expect(first.value.configFiles).toContain('CLAUDE.md');
    const before = hash();
    t.clock.advance(1);
    await m.api.trustFolder({ path: project }, P);
    // Over the limit nothing proves the content unchanged: the hash never matches again.
    expect(hash()).not.toBe(before);
  });

  it('L03 AC 47: with a basic_text backend, folders.trust fails vault.unavailable', async () => {
    const m = start({
      keyWrapper: testKeyWrapper({ backend: 'basic_text', asyncAvailable: true }),
    });
    await m.vault.ready();
    expect((await failure(m.api.trustFolder({ path: project }, P))).code).toBe('vault.unavailable');
  });

  it('L03 AC 47: a fresh desktop vault (secure backend) trusts a folder right after boot', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    const out = await m.api.trustFolder({ path: project }, P);
    expect(out.value.path).toBe(project);
  });

  it('trust needs an unlocked vault (vault.locked); untrust never fails on vault state', async () => {
    let m = start();
    await m.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    await m.api.trustFolder({ path: project }, P);
    m.close();
    m = start();
    await m.vault.ready();
    expect((await failure(m.api.trustFolder({ path: home + '/code' }, P))).code).toBe(
      'vault.locked',
    );
    await m.api.untrustFolder({ path: project }, P);
    expect(m.folders.isTrusted(project)).toBe(false);
  });

  it('commits a reviewed project and exact MAC-bound authority together, with no inherited project grants', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    const auth = m.projectTrust;
    const review = await auth.preview(project);
    const digest = '1'.repeat(64);
    expect(review.configFiles).toContain('AGENTS.md');
    expect(auth.current(project)).toBeUndefined();
    const grant = () =>
      auth.sign(
        project,
        digest,
        P,
        (tx) => {
          tx.conn
            .prepare(
              "insert into repos(id,path,name,owner,object_format,default_branch,trust,created_at,updated_at) values ('r',?,'demo','local','sha1','main','trusted',0,0)",
            )
            .run(project);
          return 'created';
        },
        { configHash: review.configHash, prior: undefined },
      );
    const before = t.feed.head();
    await expect(
      auth.sign(
        project,
        digest,
        P,
        () => {
          throw new KodaError('code.hash_stale');
        },
        { configHash: review.configHash, prior: undefined },
      ),
    ).rejects.toMatchObject({ code: 'code.hash_stale' });
    expect(auth.current(project)).toBeUndefined();
    expect(t.feed.head()).toBe(before);
    expect(await grant()).toBe('created');
    expect(m.folders.isTrusted(project)).toBe(true);
    expect(auth.current(project)).toBe(digest);
    expect(auth.current(join(project, '.claude'))).toBeUndefined();
    await expect(grant()).rejects.toMatchObject({ code: 'code.hash_stale' });
    t.db.write((tx) =>
      tx.conn
        .prepare('update trusted_folders set config_hash=replace(config_hash,?,?) where path=?')
        .run(digest, 'a'.repeat(64), project),
    );
    expect(auth.current(project)).toBeUndefined();
    expect(m.folders.isTrusted(project)).toBe(false);
  });
  it('rejects changes to reviewed config and stale approval after folder revocation', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    const auth = m.projectTrust;
    const read = async () => ({
      configHash: (await auth.preview(project)).configHash,
      prior: auth.current(project),
    });
    const digest = '1'.repeat(64);
    const original = await read();
    writeFileSync(join(project, 'AGENTS.md'), 'changed');
    await expect(auth.sign(project, digest, P, () => 1, original)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    expect(auth.current(project)).toBeUndefined();
    await auth.sign(project, digest, P, () => 1, await read());
    const reviewed = await read();
    await m.api.untrustFolder({ path: project }, P);
    await expect(auth.sign(project, '2'.repeat(64), P, () => 1, reviewed)).rejects.toMatchObject({
      code: 'code.hash_stale',
    });
    await m.api.trustFolder({ path: project }, P);
    expect(auth.current(project)).toBeUndefined();
  });
  it('rolls back a project revocation with its owner and honors locked revocation before unlock', async () => {
    let m = start();
    await m.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, P);
    const digest = '3'.repeat(64);
    const { configHash } = await m.projectTrust.preview(project);
    await m.projectTrust.sign(project, digest, P, () => 1, { configHash, prior: undefined });
    await expect(
      m.projectTrust.revoke(
        project,
        P,
        () => {
          throw new KodaError('code.hash_stale');
        },
        digest,
      ),
    ).rejects.toMatchObject({ code: 'code.hash_stale' });
    expect(m.projectTrust.current(project)).toBe(digest);
    m.close();
    m = start();
    await m.vault.ready();
    expect(await m.projectTrust.revoke(project, P, () => 17, digest)).toBe(17);
    expect(m.projectTrust.current(project)).toBeUndefined();
    expect(m.folders.isTrusted(project)).toBe(false);
    expect(m.folders.list()).toHaveLength(0);
  });
  it('L03 AC 58: a client subscribed to vault sees folders.trust', async () => {
    const m = start({ keyWrapper: testKeyWrapper() });
    await m.vault.ready();
    const head = t.feed.head();
    await m.api.trustFolder({ path: project }, P);
    const topics = t.db.conn
      .prepare('select topic from change_feed where change_seq > ?')
      .all(head) as { topic: string }[];
    expect(topics.map((r) => r.topic)).toContain('vault');
  });
});

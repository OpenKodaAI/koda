import { crc32, deflateRawSync } from 'node:zlib';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SkillImportReviewSchema } from '@koda/contracts/entities/skills';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { createLibrary, type Library } from './library';
import { hash } from './files';
import { clearSkillReviews } from './reviews';
import { createArchives } from './archives';
import { form, fixture, local, device } from './testing';

let t: ReturnType<typeof migratedTestDb>,
  f: ReturnType<typeof fixture>,
  lib: Library,
  pack: ReturnType<typeof createArchives>;
const grant = 'x'.repeat(22);
const original = Buffer.from(
  '---\r\nname: example\r\ndescription: A careful test case.\r\nlicense: MIT\r\nmetadata:\r\n  owner: Ada\r\nextra: [one, two]\r\n---\r\n<!-- hidden -->\r\nInstructions.',
);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const body = Buffer.from('A helper for counting.');
function contents() {
  return [
    { name: 'example/SKILL.md', bytes: original },
    { name: 'example/helper.txt', bytes: body },
    { name: 'example/img.png', bytes: png },
    { name: 'example/scripts/count', bytes: Buffer.from('Check.'), mode: 0o100755 },
  ];
}
const pick = { name: 'example', placement: { scope: 'global' as const }, trustScripts: false };
async function stage(path: string, kind: 'file' | 'directory' = 'file') {
  f.grants.set(grant, { path, kind });
  const result = await pack.service.importStage({ grant }, local);
  return { ...result, value: SkillImportReviewSchema.parse(result.value) };
}
beforeEach(() => {
  t = migratedTestDb();
  f = fixture(t);
  lib = createLibrary(f.deps);
  pack = createArchives(lib.ctx);
});
afterEach(() => {
  f.close();
});

it('L12 AC 26: requires a client grant and reveals comments, binary hashes and all file contents before trust', async () => {
  const input = join(f.out.path, 'picked.zip');
  await f.deps.archives.writeZip(input, contents());
  await expect(pack.service.importStage({ path: input } as never, local)).rejects.toMatchObject({
    code: 'import.invalid',
  });
  await expect(pack.service.importStage({ grant }, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  const review = (await stage(input)).value;
  expect(review.skills).toHaveLength(1);
  expect(review.skills[0]?.instructions).toBe('<!-- hidden -->\r\nInstructions.');
  expect(review.skills[0]?.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'helper.txt', text: body.toString(), script: false }),
      expect.objectContaining({ name: 'img.png', sha256: hash(png), sizeBytes: png.length }),
      expect.objectContaining({
        name: 'scripts/count',
        text: 'Check.',
        script: true,
        executable: true,
      }),
    ]),
  );
  await expect(pack.service.importStage({ grant }, local)).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  expect(lib.index(seedToolRun(t).agentId)).toEqual([]);
});

it('L12 AC 14: round-trips the original CRLF header, extra fields, source and file bytes through a fresh grant', async () => {
  const input = join(f.out.path, 'input.zip');
  await f.deps.archives.writeZip(input, contents());
  const { importId } = (await stage(input)).value;
  const saved = (await pack.service.importCommit({ importId, picks: [pick] }, local)).value[0];
  expect(saved).toMatchObject({ source: 'imported', scriptsTrusted: false, name: 'example' });
  const id = String(saved?.id);
  const result = await pack.service.export({ ids: [id] }, local);
  expect(result.value.path).toBe(f.target);
  const bytes = await f.deps.archives.readValidatedZip(
    f.target,
    f.deps.archives.SKILL_ARCHIVE_LIMITS,
  );
  for (const entry of contents())
    expect(bytes.find((f) => f.name === entry.name)?.bytes.equals(entry.bytes)).toBe(true);
  const again = (await stage(f.target)).value;
  expect(again.skills[0]?.suggestedName).toBe('example-2');
  const picks = [{ ...pick, rename: 'example-2', trustScripts: true }];
  const next = (await pack.service.importCommit({ importId: again.importId, picks }, local))
    .value[0];
  expect(next).toMatchObject({
    instructions: saved?.instructions,
    files: saved?.files,
    scriptsTrusted: true,
  });
  await expect(
    Promise.resolve().then(() =>
      pack.service.importCommit({ importId: again.importId, picks }, local),
    ),
  ).rejects.toMatchObject({ code: 'import.expired' });
});

it('L12 AC 1: rejects mismatched folders and short descriptions before any import can be committed', async () => {
  const folder = join(f.out.path, 'example');
  mkdirSync(folder);
  for (const data of [
    'name: different\ndescription: Works for a group.',
    'name: example\ndescription: Too short',
  ]) {
    writeFileSync(join(folder, 'SKILL.md'), '---\n' + data + '\n---\nPlan');
    await expect(stage(folder, 'directory')).rejects.toMatchObject({ code: 'import.invalid' });
  }
  expect(t.db.conn.prepare('select count(*) from skills').pluck().get()).toBe(0);
});

it('L12 AC 8: refuses traversal, absolute names, symlinks and a high-ratio deflated entry before staging bytes', async () => {
  const outside = join(f.out.path, 'never-written');
  for (const [i, name] of ['../never-written', outside, 'example/link'].entries()) {
    const input = join(f.out.path, 'reject-' + i + '.zip');
    await f.deps.archives.writeZip(
      input,
      [...contents(), { name, mode: 0o120777, bytes: Buffer.from('target') }].map((entry) =>
        name === 'example/link' || entry.name !== name ? entry : { ...entry, mode: 0o100644 },
      ),
    );
    await expect(stage(input)).rejects.toMatchObject({
      code: expect.stringMatching(/^import\.(unsafe_path|invalid)$/),
    });
  }
  const file = join(f.out.path, 'ratio.zip');
  const bytes = Buffer.alloc(128 * 1024, 65);
  const packed = deflateRawSync(bytes);
  expect(bytes.length / packed.length).toBeGreaterThan(200);
  // Use the product writer to build the zip structure, then describe these already-deflated bytes.
  await f.deps.archives.writeZip(file, [{ name: 'example/file', bytes: packed }]);
  const zip = readFileSync(file);
  const central = zip.readUInt32LE(zip.length - 6);
  zip.writeUInt16LE(8, 8);
  zip.writeUInt16LE(8, central + 10);
  zip.writeUInt32LE(crc32(bytes), central - 12);
  zip.writeUInt32LE(bytes.length, central - 4);
  zip.writeUInt32LE(crc32(bytes), central + 16);
  zip.writeUInt32LE(bytes.length, central + 24);
  writeFileSync(file, zip);
  await expect(stage(file)).rejects.toMatchObject({ code: 'import.too_large' });
  expect(existsSync(outside)).toBe(false);
  expect(readdirSync(f.out.path).every((name) => name.endsWith('.zip'))).toBe(true);
  expect(t.db.conn.prepare('select count(*) from blob_refs').pluck().get()).toBe(0);
});

it('sanitizes text before hashing and skips contaminated binaries without discarding the other picks', async () => {
  const input = join(f.out.path, 'sample.zip');
  const marker = 'synthetic-value';
  lib.ctx.redact = (s) => s.replaceAll(marker, '[removed]');
  await f.deps.archives.writeZip(input, [
    { name: 'example/SKILL.md', bytes: Buffer.concat([original, Buffer.from(marker)]) },
    { name: 'example/helper.txt', bytes: Buffer.from(marker) },
    {
      name: 'ignore/SKILL.md',
      bytes: Buffer.from(original.toString().replace('example', 'ignore')),
    },
    { name: 'ignore/img.bin', bytes: Buffer.from('\0' + marker) },
  ]);
  const { importId, skills } = (await stage(input)).value;
  expect(skills).toHaveLength(1);
  expect(JSON.stringify(skills)).not.toContain(marker);
  expect(skills[0]).toMatchObject({
    secretDetected: true,
    instructions: expect.stringContaining('[removed]'),
    files: [{ name: 'helper.txt', sha256: hash('[removed]'), text: '[removed]' }],
  });
  const result = await pack.service.importCommit(
    { importId, picks: [{ ...pick, trustScripts: true }] },
    local,
  );
  expect(result.value[0]?.scriptsTrusted).toBe(false);
  const exported = await pack.exportFiles(String(result.value[0]?.id));
  expect(exported.find((f) => f.name === 'helper.txt')?.bytes.toString()).toBe('[removed]');
  expect(
    t.db.conn.prepare('select 1 from blobs where id=?').get('blb_' + hash(marker)),
  ).toBeUndefined();
});

it('rechecks quarantine and client ownership, rolls back failed imports and releases expired stages', async () => {
  const folder = join(f.out.path, 'example');
  mkdirSync(folder);
  writeFileSync(join(folder, 'SKILL.md'), original);
  const helper = join(folder, 'helper.txt');
  writeFileSync(helper, body);
  f.sources.add(helper);
  await expect(stage(folder, 'directory')).rejects.toMatchObject({ code: 'guardrail.denied' });
  f.sources.clear();
  const { importId } = (await stage(folder, 'directory')).value;
  const input = { importId, picks: [pick] };
  const commit = async () => pack.service.importCommit(input, local);
  await expect(
    pack.service.importCommit(input, { ...local, clientId: 'other' }),
  ).rejects.toMatchObject({ code: 'import.expired' });
  f.sources.add(helper);
  await expect(commit()).rejects.toMatchObject({ code: 'guardrail.denied' });
  f.sources.clear();
  t.db.setBeforeCommit(() => {
    throw new Error('abort');
  });
  await expect(commit()).rejects.toThrow('abort');
  t.db.setBeforeCommit(undefined);
  expect(t.db.conn.prepare('select count(*) from skills').pluck().get()).toBe(0);
  expect(
    t.db.conn
      .prepare("select count(*) from blob_refs where owner_id glob 'review:*:text:*'")
      .pluck()
      .get(),
  ).toBe(1);
  t.clock.advance(3_600_001);
  pack.expire();
  await expect(commit()).rejects.toMatchObject({ code: 'import.expired' });
  expect(
    t.db.conn
      .prepare("select count(*) from blob_refs where owner_id glob 'review:*:text:*'")
      .pluck()
      .get(),
  ).toBe(0);
});

it('reopens a sanitized stage after restart and refuses swapped content before trusting a file', async () => {
  const file = join(f.out.path, 'picked.zip');
  await f.deps.archives.writeZip(file, contents());
  const { importId } = (await stage(file)).value;

  pack = createArchives(createLibrary(f.deps).ctx);
  const known = f.deps.blobs.resolve('blb_' + hash(body));
  if (!known) throw new Error('stage missing');
  writeFileSync(known.path, 'B helper for counting.');
  const input = { importId, picks: [{ ...pick, trustScripts: true }] };
  await expect(pack.service.importCommit(input, local)).rejects.toMatchObject({
    code: 'skill.file_not_found',
  });
  writeFileSync(known.path, body);
  const result = await pack.service.importCommit(input, local);
  expect(result.value[0]?.scriptsTrusted).toBe(true);
  expect(
    t.db.conn
      .prepare("select count(*) from blob_refs where owner_id glob 'review:*'")
      .pluck()
      .get(),
  ).toBe(0);
});

it('keeps the plan private, gives a large text its own review handle and strips staging from detached copies', async () => {
  const input = join(f.out.path, 'large.zip');
  const text = 'text '.repeat(8000);
  await f.deps.archives.writeZip(input, [
    ...contents(),
    { name: 'example/large.txt', bytes: Buffer.from(text) },
  ]);
  const { importId, skills } = (await stage(input)).value;
  const item = skills[0]?.files.find((f) => f.name === 'large.txt');
  expect(item?.text).toBeUndefined();
  expect(item?.textBlobId).toBe('blb_' + hash(text));
  const entries = t.db.conn
    .prepare("select owner_id owner,blob_id blob from blob_refs where owner_id glob 'review:*'")
    .all() as { owner: string; blob: string }[];
  const manifest = entries.find((e) => e.owner.includes(':manifest:'));
  expect(manifest).toBeDefined();
  expect(JSON.stringify(skills)).not.toContain(String(manifest?.blob));
  expect(entries.find((e) => e.blob === item?.textBlobId)?.owner).toContain(':text:');
  expect(entries.find((e) => e.blob === 'blb_' + hash(png))?.owner).toContain(':file:');
  const standalone = (await lib.service.create({ form: form('keep') }, local)).value;
  t.db.write((tx) => clearSkillReviews(tx.conn));
  expect(await lib.service.get({ id: standalone.id }, local)).toMatchObject({ name: 'keep' });
  await expect(pack.service.importCommit({ importId, picks: [pick] }, local)).rejects.toMatchObject(
    { code: 'import.expired' },
  );
});

it('refuses a trusted import or an explicit later trust decision when the reviewed bytes have changed', async () => {
  const path = join(f.out.path, 'picked.zip');
  await f.deps.archives.writeZip(path, contents());
  const { importId } = (await stage(path)).value;
  const saved = (await pack.service.importCommit({ importId, picks: [pick] }, local)).value[0];
  const id = String(saved?.id);
  const blob = f.deps.blobs.resolve('blb_' + hash(body));
  if (!blob) throw new Error('Imported attachment not found');
  writeFileSync(blob.path, 'B helper for counting.');
  await expect(
    Promise.resolve().then(() => lib.service.trustScripts({ id, version: 1 }, local)),
  ).rejects.toMatchObject({ code: 'skill.file_not_found' });
  expect((await lib.service.get({ id }, local)).scriptsTrusted).toBe(false);
});

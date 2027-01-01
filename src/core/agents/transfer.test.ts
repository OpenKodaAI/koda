import { ImportReviewSchema } from '@koda/contracts/entities/agent-import';
import { existsSync, readdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fakeHostBridge } from '../api/testing';
import { writeZip } from '../storage';
import { accept, source, transferFixture } from './testing/transfer-fixture';
import { LOCAL, DEVICE } from './testing';
import { REVIEW_TTL } from './import-routines';

let h: ReturnType<typeof transferFixture>;
beforeEach(() => {
  h = transferFixture(
    fakeHostBridge({
      'os.pickSave': ({ defaultName }) => ({ path: join(h.home, defaultName ?? 'out') }),
    }),
  );
});
afterEach(() => h.close());

const documents = {
  'skills/example/SKILL.md':
    '---\nname: example\ndescription: A careful test case.\n---\nReview the task.',
  'skills/example/scripts/count': 'Read a count.',
};
const reviewPath = (id: string) => join(h.dataDir, 'tmp', 'imports', id);
const refs = () =>
  h.db.conn
    .prepare(
      "select owner_id from blob_refs where owner_id glob 'agent-import:*' or owner_id glob 'review:*' or owner_id glob 'stage:*'",
    )
    .pluck()
    .all();
const other = { ...LOCAL, clientId: 'second-window' };

it('L10 AC 18: refuses traversal, absolute paths, ZIP symlinks and a 1000:1 entry without extraction', async () => {
  const outside = join(h.home, 'outside');
  const open = async (path: string) => h.api.importStage({ grant: h.grant(path, 'file') }, LOCAL);
  const base = { name: 'agent.json', bytes: Buffer.from(JSON.stringify(source())) };
  for (const [i, entry] of [
    { name: '../evil' },
    { name: outside },
    { name: 'knowledge/link', mode: 0o120777 },
  ].entries()) {
    const path = join(h.home, i + '.zip');
    await writeZip(path, [base, { ...entry, bytes: Buffer.from(outside) }]);
    await expect(open(path)).rejects.toMatchObject({ code: 'import.unsafe_path' });
  }
  const file = join(h.home, 'ratio.zip');
  const raw = Buffer.alloc(4 * 1024 * 1024, 65),
    packed = deflateRawSync(raw);
  expect(raw.length / packed.length).toBeGreaterThanOrEqual(1000);
  await writeZip(file, [{ name: 'knowledge/a', bytes: packed }]);
  const zip = readFileSync(file);
  const central = zip.readUInt32LE(zip.length - 6);
  for (const method of [8, central + 10]) zip.writeUInt16LE(8, method);
  for (const crc of [central - 12, central + 16]) zip.writeUInt32LE(crc32(raw), crc);
  for (const size of [central - 4, central + 24]) zip.writeUInt32LE(raw.length, size);
  writeFileSync(file, zip);
  await expect(open(file)).rejects.toMatchObject({ code: 'import.too_large' });
  expect(existsSync(outside)).toBe(false);
  expect(existsSync(join(h.dataDir, 'tmp', 'imports', 'evil'))).toBe(false);
  expect(readdirSync(h.home)).toEqual(['0.zip', '1.zip', '2.zip', 'ratio.zip']);
  expect(refs()).toEqual([]);
});

it('accepts a single picked folder or archive and binds every review operation to its local client', async () => {
  const dir = h.folder(),
    grant = h.grant(dir);
  await expect(h.api.importStage({ grant }, DEVICE)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  await expect(h.api.importStage({ grant }, other)).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  const value = ImportReviewSchema.parse((await h.api.importStage({ grant }, LOCAL)).value);
  await expect(h.api.importStage({ grant }, LOCAL)).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  expect((await h.api.importReviews({ limit: 10 }, other)).items).toEqual([]);
  await expect(h.api.importCommit(accept(value.importId), other)).rejects.toMatchObject({
    code: 'import.expired',
  });
  expect(() => h.api.importDiscard({ importId: value.importId }, other)).toThrow(
    expect.objectContaining({ code: 'import.expired' }),
  );
  const path = join(h.home, 'wrapped.zip');
  await writeZip(path, [
    { name: 'example.koda-agent/agent.json', bytes: Buffer.from(JSON.stringify(source())) },
  ]);
  const second = await h.api.importStage({ grant: h.grant(path, 'file') }, LOCAL);
  const page = await h.api.importReviews({ limit: 1 }, LOCAL);
  const next = await h.api.importReviews({ limit: 1, cursor: page.nextCursor ?? '' }, LOCAL);
  expect([...page.items, ...next.items].map((i) => i.importId).sort()).toEqual(
    [value.importId, second.value.importId].sort(),
  );
  expect(next.nextCursor).toBeNull();
  await h.api.importDiscard({ importId: value.importId }, LOCAL);
  expect(existsSync(reviewPath(value.importId))).toBe(false);
  await expect(h.api.importCommit(accept(value.importId), LOCAL)).rejects.toMatchObject({
    code: 'import.expired',
  });
});

it('does not consult the picked folder again and refuses altered staging, changed targets and duplicate commitments', async () => {
  const dir = h.folder(source(), documents);
  const review = await h.stage(dir);
  review.name = 'Injected';
  writeFileSync(join(dir, 'agent.json'), 'changed');
  const saved = await h.api.importCommit(accept(review.importId), LOCAL);
  expect(saved.value.instructions).toBe(source().agent.instructions);
  await expect(h.api.importCommit(accept(review.importId), LOCAL)).rejects.toMatchObject({
    code: 'import.expired',
  });
  const stale = await h.stage(h.folder(source(), documents));
  writeFileSync(join(reviewPath(stale.importId), 'skills/example/scripts/count'), 'changed');
  await expect(
    h.api.importCommit(
      { ...accept(stale.importId, 'New'), acceptSkills: ['example'], trustScripts: ['example'] },
      LOCAL,
    ),
  ).rejects.toMatchObject({ code: 'import.invalid' });
  const staged = await h.stage(h.folder());
  const path = join(reviewPath(staged.importId), 'agent.json');
  const outside = join(h.home, 'outside.txt');
  writeFileSync(outside, 'unchanged');
  symlinkSync(outside, join(reviewPath(staged.importId), 'alias'));
  writeFileSync(path, 'altered');
  await expect(h.api.importCommit(accept(staged.importId, 'New'), LOCAL)).rejects.toMatchObject({
    code: 'import.invalid',
  });
  expect(readFileSync(outside, 'utf8')).toBe('unchanged');
  expect(refs()).toEqual([]);
});

it('drops all temporary handles and review data at expiry or boot without touching committed definitions', async () => {
  const pkg = () =>
    h.folder(source(), {
      ...documents,
      'skills/example/large.txt': 'b'.repeat(6000),
      'knowledge/a.txt': 'faq',
    });
  const entry = await h.stage(pkg());
  expect(refs().some((r) => String(r).startsWith('review:'))).toBe(true);
  h.clock.advance(REVIEW_TTL);
  await expect(h.api.importCommit(accept(entry.importId), LOCAL)).rejects.toMatchObject({
    code: 'import.expired',
  });
  h.transfer.maintain();
  expect(existsSync(reviewPath(entry.importId))).toBe(false);
  expect(refs()).toEqual([]);
  const fresh = await h.stage(pkg());
  const next = h.start();
  await expect(next.service.importCommit(accept(fresh.importId), LOCAL)).rejects.toMatchObject({
    code: 'import.expired',
  });
  expect(
    h.db.conn.prepare('select state,review,manifest,staging_dir from agent_imports').all(),
  ).toEqual(Array(2).fill({ state: 'expired', review: '{}', manifest: '{}', staging_dir: '' }));
  expect(refs().filter((id) => !String(id).startsWith('stage:'))).toEqual([]);
});

it('drops executable trust when source was redacted and never accepts an unseen skill or a pin outside the chosen notes', async () => {
  const dir = h.folder(source(), {
    ...documents,
    'skills/example/scripts/count': 'return synthetic-marker;',
  });
  const s = await h.stage(dir);
  expect(s.skills[0]).toMatchObject({
    name: 'example',
    secretDetected: true,
    files: [{ text: 'return [redacted];', script: true }],
  });
  const decision = accept(s.importId);
  for (const input of [
    { ...decision, pinMemory: ['0'] },
    { ...decision, acceptSkills: ['unknown'] },
    { ...decision, acceptSkills: ['example'], trustScripts: ['example'] },
  ])
    await expect(h.api.importCommit(input, LOCAL)).rejects.toMatchObject({
      code: 'import.invalid',
    });
  const result = await h.api.importCommit({ ...decision, acceptSkills: ['example'] }, LOCAL);
  expect(h.skills.index(result.value.id).find((f) => f.name === 'example')?.scriptsTrusted).toBe(
    false,
  );
  expect(refs()).toEqual([]);
});

it('rejects a forged archive or direct path before redeeming the window grant', async () => {
  const dir = h.folder();
  const grant = h.grant(dir);
  await expect(
    h.api.importStage({ ...{ fromArchive: { path: dir } }, grant }, LOCAL),
  ).rejects.toMatchObject({ code: 'import.invalid' });
  await expect(h.api.importStage({ ...{ path: dir }, grant }, LOCAL)).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });
  const staged = await h.api.importStage({ grant }, LOCAL);
  expect(staged.value.name).toBe(source().agent.identity.name);
});

it('never publishes a changed or unsupported package and releases earlier copies on a later skill failure', async () => {
  const invalidVersion = h.folder({ ...source(), kodaAgent: 2 });
  await expect(h.stage(invalidVersion)).rejects.toMatchObject({
    code: 'import.version_unsupported',
  });
  const invalidSkill = h.folder(source(), {
    ...documents,
    'knowledge/note.txt': 'for later',
    'skills/missing/README.md': 'No instructions',
  });
  await expect(h.stage(invalidSkill)).rejects.toMatchObject({ code: 'import.invalid' });
  expect((await h.api.importReviews({ limit: 20 }, LOCAL)).items).toEqual([]);
  expect(refs()).toEqual([]);
  expect(readdirSync(join(h.dataDir, 'tmp', 'imports'))).toEqual([]);
});

it('ignores untrusted review row contents and resolves name collisions by explicit retry only', async () => {
  const first = await h.stage(h.folder());
  const second = await h.stage(h.folder());
  await h.api.importCommit(accept(first.importId), LOCAL);
  await expect(h.api.importCommit(accept(second.importId), LOCAL)).rejects.toMatchObject({
    code: 'agent.name_taken',
  });
  expect((await h.api.importReviews({ limit: 20 }, LOCAL)).items.map((r) => r.importId)).toEqual([
    second.importId,
  ]);
  await h.api.importCommit(accept(second.importId, 'Alternative'), LOCAL);
  const tampered = await h.stage(h.folder());
  h.db.conn
    .prepare("update agent_imports set review=json_set(review,'$.name','Replaced') where id=?")
    .run(tampered.importId);
  await expect(
    h.api.importCommit(accept(tampered.importId, 'Unsafe'), LOCAL),
  ).rejects.toMatchObject({ code: 'import.expired' });
  expect(h.db.conn.prepare('select name from agents order by name').pluck().all()).toEqual([
    'Alternative',
    'Imported',
  ]);
});

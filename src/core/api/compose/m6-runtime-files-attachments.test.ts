import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { attachmentCases } from './m6-runtime-attachment-fixture';

const setup = attachmentCases(() => startFakeProviderServer([...defaultRoutes]));

it('L05 §3.1, L14 §5.4: copies only the current unpruned adaptation, exposes it, and cleans up on failure', async () => {
  const f = await setup(true);
  await f.add(['removed.txt', Buffer.from('discard')], ['user-name.txt', Buffer.from('report')]);
  const compact = f.k.ids.next('cmp');
  f.t.db
    .prepare(
      "insert into compactions(id,session_id,trigger,strategy,status,tokens_before,created_at) values(?,?,'manual','prune','applied',1,1)",
    )
    .run(compact, f.sessionId);
  f.t.db
    .prepare("insert into context_prunes values (?,'attachment',?,?,1)")
    .run(f.sessionId, f.messageId + ':0', compact);
  const calls = vi.spyOn(f.source, 'parts');
  const { lease, relative, paths } = await f.begin();
  expect(calls).toHaveBeenCalledOnce();
  expect(calls.mock.calls[0]?.[3]?.skipOrdinals).toEqual(new Set([0]));
  expect(relative).toHaveLength(1);
  expect(isAbsolute(relative[0]!)).toBe(false);
  expect(relative[0]).not.toContain('user-name');
  expect(paths[0]!.startsWith(join(f.cwd, '.koda', 'attachments'))).toBe(true);
  expect(readFileSync(paths[0]!, 'utf8')).toBe('report');
  if (process.platform !== 'win32') {
    expect(statSync(paths[0]!).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(paths[0]!)).mode & 0o777).toBe(0o700);
  }
  expect(f.taint.state(f.sessionId)).toBe('exposed');
  expect(() => lease.attachments(f.k.ids.next('run'))).toThrow();
  const proof = f.t.db.prepare('select proof from cli_attachment_copies').pluck().get();
  expect(proof).toBeTypeOf('string');
  expect(String(proof)).not.toContain('user-name');
  expect(String(proof)).not.toContain('report');
  await lease.release();
  expect(existsSync(dirname(paths[0]!))).toBe(false);
  expect(f.t.db.prepare('select count(*) from cli_attachment_copies').pluck().get()).toBe(0);
  expect(f.source.list(f.messageId)).toHaveLength(2);
  expect(() => lease.attachments(f.runId)).toThrow();
});
it('L14 §5.4: copies an EXIF-free image derivative and withholds an executable body', async () => {
  const f = await setup();
  f.profile({ input: ['text', 'image'] });
  const image = await sharp({ create: { width: 120, height: 72, channels: 3, background: 'blue' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 1, 2, 0, 0, 0, 0]);
  await f.add(['portrait.jpg', image], ['executable.bin', binary]);
  const { lease, paths } = await f.begin();
  expect(paths).toHaveLength(2);
  const result = await sharp(paths[0]!).metadata();
  expect(result.exif).toBeUndefined();
  expect([result.width, result.height]).toEqual([72, 120]);
  expect(readFileSync(paths[1]!)).not.toEqual(binary);
  expect(paths[1]).toMatch(/\.txt$/);
  await lease.afterTurn(f.runId);
  expect(paths.some((p) => existsSync(p))).toBe(false);
});
it.each(['foreign', 'pruned owner', 'released', 'changed bytes'] as const)(
  'L14 §5.4: denies %s before a file reaches a CLI',
  async (mode) => {
    const f = await setup();
    const [ref] = await f.add(['report.txt', Buffer.from('original')]);
    if (mode === 'foreign') {
      const other = await f.turn(await f.extra());
      f.t.db.prepare('update runs set input_message_id=? where id=?').run(f.messageId, other.runId);
      await expect(
        other.start().beforeTurn(other.runId, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'guardrail.denied' });
    } else {
      if (mode === 'pruned owner')
        f.t.db
          .prepare("delete from blob_refs where owner_kind='attachment' and owner_id=?")
          .run(f.messageId + ':0');
      if (mode === 'released') {
        const parts = f.source.parts;
        vi.spyOn(f.source, 'parts').mockImplementation(async (...args) => {
          const result = await parts(...args);
          f.k.db.write((tx) => f.source.release(tx, f.messageId));
          return result;
        });
      }
      if (mode === 'changed bytes') {
        const item = f.d.storage.blobs.resolve(ref!.blobId);
        if (!item) throw new Error('Missing blob');
        writeFileSync(item.path, 'tampered');
      }
      const lease = f.start();
      await expect(lease.beforeTurn(f.runId, new AbortController().signal)).rejects.toThrow();
      await lease.afterTurn(f.runId);
    }
    expect(f.t.db.prepare('select count(*) from cli_attachment_copies').pluck().get()).toBe(0);
  },
);
it('L14 §5.4: a replaced or hardlinked copy is denied for dispatch and survives cleanup', async () => {
  const f = await setup();
  await f.add(
    ['first.txt', Buffer.from('one')],
    ['second.txt', Buffer.from('two')],
    ['third.txt', Buffer.from('three')],
  );
  const { lease, paths } = await f.begin();
  const [a, b] = paths;
  renameSync(a!, a! + '.old');
  writeFileSync(a!, 'one');
  linkSync(b!, join(f.cwd, 'my-file.txt'));
  expect(() => lease.attachments(f.runId)).toThrow();
  await lease.afterTurn(f.runId);
  expect(readFileSync(a!, 'utf8')).toBe('one');
  expect(readFileSync(b!, 'utf8')).toBe('two');
  expect(existsSync(paths[2]!)).toBe(false);
});
it('L14 §5.4: a symlinked copy root cannot redirect staging', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('original')]);
  const outside = join(f.t.home, 'outside');
  mkdirSync(outside);
  mkdirSync(join(f.cwd, '.koda'), { recursive: true });
  symlinkSync(outside, join(f.cwd, '.koda', 'attachments'), 'junction');
  const lease = f.start();
  await expect(lease.beforeTurn(f.runId, new AbortController().signal)).rejects.toThrow();
  expect(f.t.db.prepare('select count(*) from cli_attachment_copies').pluck().get()).toBe(0);
  expect(readdirSync(outside)).toEqual([]);
});
it('L14 §5.4: an unverified receipt never authorizes removal, a local restart retires a verified stale copy after unlock', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('staged')]);
  const { lease, paths } = await f.begin();
  const proof = f.t.db.prepare('select proof from cli_attachment_copies').pluck().get();
  if (typeof proof !== 'string') throw new Error('Missing copy receipt');
  f.t.db.prepare("update cli_attachment_copies set proof='invalid'").run();
  await lease.release();
  expect(existsSync(paths[0]!)).toBe(true);
  f.t.db.prepare('update cli_attachment_copies set proof=?').run(proof);
  f.complete();
  await f.t.restart(false, { locked: true });
  expect(existsSync(paths[0]!)).toBe(true);
  await f.t.unlock();
  await f.current().runtimeFiles.recovered();
  expect(existsSync(paths[0]!)).toBe(false);
});
it('L14 §5.4: a cancelled adaptation releases its turn state and publishes no paths', async () => {
  const f = await setup();
  await f.add(['report.txt', Buffer.from('cancelled')]);
  const abort = new AbortController();
  const parts = f.source.parts;
  vi.spyOn(f.source, 'parts').mockImplementation(async (...args) => {
    const result = await parts(...args);
    abort.abort();
    return result;
  });
  const lease = f.start();
  await expect(lease.beforeTurn(f.runId, abort.signal)).rejects.toMatchObject({
    code: 'rpc.cancelled',
  });
  expect(() => lease.attachments(f.runId)).toThrow();
  await lease.afterTurn(f.runId);
  expect(f.t.db.prepare('select count(*) from cli_attachment_copies').pluck().get()).toBe(0);
});

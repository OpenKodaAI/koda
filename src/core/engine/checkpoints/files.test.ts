import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Id } from '@koda/contracts/ids';
import { toKodaError } from '@koda/contracts/errors';
import { migratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { createSessionsService } from '../runs/service';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { localRewindFiles } from './files';
import { createCheckpointStore } from './store';

/**
 * L06 §5.13 preimage restore end to end (S2): two runs write through the file tools' checkpoint
 * calls, then `sessions.rewind { files: 'restore' }` puts the files back through a real
 * `LocalWorkspace` and content-addressed blobs.
 */

let h: EngineHarness;
let dir: ReturnType<typeof tempDir>;
let work: string;
let agentId: string;
let conversationId: Id<'cnv'>;
let service: ReturnType<typeof createSessionsService>;
const blobs = new Map<string, Uint8Array>();
let token = 0;
let beforeBlobRead: (() => void) | undefined;

const sha = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');

/** Stores `bytes` under `id` (default: its content address) with its `blobs` row. */
function putBlob(bytes: Uint8Array, id = `blb_${sha(bytes)}`): string {
  blobs.set(id, bytes);
  h.db.write((tx) =>
    tx.conn
      .prepare(
        `insert into blobs (id, size_bytes, mime, created_at) values (?, ?, 'text/plain', 0)
         on conflict do nothing`,
      )
      .run(id, bytes.length),
  );
  return id;
}
const bytesOf = (text: string) => new TextEncoder().encode(text);
const read = (name: string) => readFileSync(join(work, name), 'utf8');

beforeEach(() => {
  h = engineHarness(migratedTestDb());
  dir = tempDir();
  work = join(dir.path, 'work');
  mkdirSync(work);
  blobs.clear();
  beforeBlobRead = undefined;
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
  h.ctx.rewindFiles = localRewindFiles({
    clock: h.clock,
    token: () => (token += 1).toString(16).padStart(8, '0'),
    trashDir: join(dir.path, 'trash'),
    denylist: () => [join(dir.path, 'secret')],
    caseInsensitive: false,
    readBlob: (id) => {
      beforeBlobRead?.();
      return Promise.resolve(blobs.get(id) ?? null);
    },
  });
});
afterEach(() => {
  h.close();
  dir.cleanup();
});

/** A run that writes files the way a file tool does: preimage before, sha256 after. */
function runWriting(text: string, writes: Record<string, string>) {
  const sent = h.send(conversationId, text);
  const store = createCheckpointStore(h.ctx);
  for (const [name, content] of Object.entries(writes)) {
    const path = join(work, name);
    let blobId: string | null = null;
    let mode: number | null = null;
    if (existsSync(path)) {
      blobId = putBlob(readFileSync(path));
      mode = statSync(path).mode & 0o777;
    }
    h.db.write((tx) => store.recordPreimage(tx, { runId: sent.runId, path, blobId, mode }));
    writeFileSync(path, content);
    h.db.write((tx) => store.recordAfter(tx, { runId: sent.runId, path, sha256: sha(content) }));
  }
  const messageId = h.core.writer.startAgentMessage(sent.runId, agentId);
  h.core.writer.delta(messageId, 'text', 'done');
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(sent.runId, 'final', 'system');
  return sent;
}

describe('rewind with restore over the workspace (L06 §5.13 preimage case)', () => {
  it('L06 AC 21: two runs’ files return to their state before the target run; a user file is untouched', async () => {
    writeFileSync(join(work, 'b.txt'), 'b original', { mode: 0o640 });
    const target = runWriting('first', { 'a.txt': 'a by run 1', 'b.txt': 'b by run 1' });
    runWriting('second', { 'a.txt': 'a by run 2', 'b.txt': 'b by run 2' });
    writeFileSync(join(work, 'c.txt'), 'the user made this');

    const done = await service.rewind(
      { conversationId, toMessageId: target.messageId, files: 'restore' },
      'local-desktop',
    );
    expect([...done.value.restoredPaths].sort()).toEqual(
      [join(work, 'a.txt'), join(work, 'b.txt')].sort(),
    );
    expect(existsSync(join(work, 'a.txt'))).toBe(false);
    expect(read('b.txt')).toBe('b original');
    // Windows keeps only the read-only bit, so a writable file always reads back as 0o666.
    expect(statSync(join(work, 'b.txt')).mode & 0o777).toBe(
      process.platform === 'win32' ? 0o666 : 0o640,
    );
    expect(read('c.txt')).toBe('the user made this');
    // The created file went to Koda's trash, not away.
    expect(existsSync(join(dir.path, 'trash'))).toBe(true);
  });

  it('L06 AC 22: a user edit after the last run is a conflict listing it; force restores', async () => {
    writeFileSync(join(work, 'b.txt'), 'b original');
    const target = runWriting('first', { 'b.txt': 'b by run 1' });
    runWriting('second', { 'b.txt': 'b by run 2', 'd.txt': 'd by run 2' });
    writeFileSync(join(work, 'b.txt'), 'edited by the user');
    const input = { conversationId, toMessageId: target.messageId, files: 'restore' as const };
    await expect(service.rewind(input, 'local-desktop')).rejects.toMatchObject({
      code: 'rewind.conflict',
      messageRef: { params: { paths: join(work, 'b.txt') } },
    });
    // Nothing was touched by the refused rewind.
    expect(read('b.txt')).toBe('edited by the user');
    expect(read('d.txt')).toBe('d by run 2');
    await service.rewind({ ...input, force: true }, 'local-desktop');
    expect(read('b.txt')).toBe('b original');
    expect(existsSync(join(work, 'd.txt'))).toBe(false);
  });

  it('L06 AC 22: a confirmation covers one checkpoint even if all conflicts have disappeared', async () => {
    const target = runWriting('first', { 'a.txt': 'a by run 1' });
    const input = { conversationId, toMessageId: target.messageId, files: 'restore' as const };
    await expect(
      service.rewind(
        {
          ...input,
          force: true,
          expectedConflictDigest: 'f'.repeat(64),
        },
        'local-desktop',
      ),
    ).rejects.toMatchObject({
      code: 'rewind.conflict',
      messageRef: { params: { count: 0, paths: '' } },
    });
    expect(read('a.txt')).toBe('a by run 1');
  });

  it('L06 AC 22: a different preimage or mode invalidates a reviewed restore', async () => {
    const path = join(work, 'a.txt');
    writeFileSync(path, 'before');
    const target = runWriting('first', { 'a.txt': 'by the agent' });
    writeFileSync(path, 'my change');
    const input = { conversationId, toMessageId: target.messageId, files: 'restore' as const };
    const old = await service.rewind(input, 'local-desktop').then(() => undefined, toKodaError);
    const digest = old?.messageRef.params?.digest;
    if (typeof digest !== 'string') throw new Error('Missing review digest');
    h.db.write((tx) =>
      tx.conn.prepare('update file_preimages set mode = 0 where path = ?').run(path),
    );
    await expect(
      service.rewind(
        {
          ...input,
          force: true,
          expectedConflictDigest: digest,
        },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'rewind.conflict' });
    expect(read('a.txt')).toBe('my change');
  });

  it('L06 AC 22: edits during the blob read cannot be overwritten', async () => {
    const path = join(work, 'a.txt');
    writeFileSync(path, 'before');
    const target = runWriting('first', { 'a.txt': 'agent edit' });
    beforeBlobRead = () => writeFileSync(path, 'simultaneous change');
    const input = { conversationId, toMessageId: target.messageId, files: 'restore' as const };
    await expect(service.rewind(input, 'local-desktop')).rejects.toMatchObject({
      code: 'rewind.conflict',
    });
    expect(read('a.txt')).toBe('simultaneous change');
  });

  it('L06 AC 22: force cannot move a new directory and unrelated files into the trash', async () => {
    const target = runWriting('first', { 'a.txt': 'temporary' });
    const path = join(work, 'a.txt');
    renameSync(path, join(work, 'renamed.txt'));
    mkdirSync(path);
    writeFileSync(join(path, 'private.txt'), 'belongs to the user');
    const input = { conversationId, toMessageId: target.messageId, files: 'restore' as const };
    await expect(service.rewind({ ...input, force: true }, 'local-desktop')).rejects.toMatchObject({
      code: 'rewind.conflict',
    });
    expect(read('a.txt/private.txt')).toBe('belongs to the user');
  });

  it('L06 AC 22: a run whose checkpoint was skipped for budget makes restore to it return rewind.no_checkpoint', async () => {
    const target = runWriting('first', { 'a.txt': 'a' });
    h.db.write((tx) =>
      tx.conn
        .prepare("update checkpoints set status = 'skipped' where run_id = ?")
        .run(target.runId),
    );
    runWriting('second', { 'b.txt': 'b' });
    await expect(
      service.rewind(
        { conversationId, toMessageId: target.messageId, files: 'restore' },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'rewind.no_checkpoint' });
    expect(read('a.txt')).toBe('a');
  });

  it('a busy session refuses before any file is restored', async () => {
    const target = runWriting('first', { 'a.txt': 'a' });
    h.send(conversationId, 'still running');
    await expect(
      service.rewind(
        { conversationId, toMessageId: target.messageId, files: 'restore', force: true },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'conversation.busy' });
    expect(read('a.txt')).toBe('a');
  });

  it('applies the path checks: a symlinked directory, a denylisted path and a corrupt blob are refused', async () => {
    const secret = join(dir.path, 'secret');
    mkdirSync(secret);
    writeFileSync(join(secret, 'key'), 'original key');
    const store = createCheckpointStore(h.ctx);
    const target = h.send(conversationId, 'writes a denied path');
    const keyBlob = putBlob(bytesOf('original key'));
    h.db.write((tx) => {
      store.recordPreimage(tx, {
        runId: target.runId,
        path: join(secret, 'key'),
        blobId: keyBlob,
        mode: null,
      });
      store.recordAfter(tx, { runId: target.runId, path: join(secret, 'key'), sha256: null });
    });
    h.core.transitions.apply(target.runId, 'final', 'system');
    const input = {
      conversationId,
      toMessageId: target.messageId,
      files: 'restore' as const,
      force: true,
    };
    await expect(service.rewind(input, 'local-desktop')).rejects.toMatchObject({
      code: 'guardrail.denylisted_path',
    });
    expect(readFileSync(join(secret, 'key'), 'utf8')).toBe('original key');

    // A directory swapped for a symlink since the run: the write does not follow it.
    const outside = join(dir.path, 'outside');
    mkdirSync(outside);
    const linked = join(work, 'linked');
    symlinkSync(outside, linked);
    const second = h.send(conversationId, 'writes through a link');
    const blob = putBlob(bytesOf('x'));
    h.db.write((tx) => {
      store.recordPreimage(tx, {
        runId: second.runId,
        path: join(linked, 'f.txt'),
        blobId: blob,
        mode: null,
      });
    });
    h.core.transitions.apply(second.runId, 'final', 'system');
    await expect(
      service.rewind({ ...input, toMessageId: second.messageId }, 'local-desktop'),
    ).rejects.toBeTruthy();
    expect(existsSync(join(outside, 'f.txt'))).toBe(false);

    // A blob whose bytes do not match its address is never written back.
    const third = h.send(conversationId, 'corrupt blob');
    const bad = putBlob(bytesOf('tampered'), `blb_${sha('expected')}`);
    h.db.write((tx) =>
      store.recordPreimage(tx, {
        runId: third.runId,
        path: join(work, 'e.txt'),
        blobId: bad,
        mode: null,
      }),
    );
    h.core.transitions.apply(third.runId, 'final', 'system');
    await expect(
      service.rewind({ ...input, toMessageId: third.messageId }, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'storage.blob_corrupt' });
    expect(existsSync(join(work, 'e.txt'))).toBe(false);
  });
});

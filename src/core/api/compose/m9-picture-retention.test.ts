import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sha256Hex } from '../../workspace';
import { POLL, sessionCores, type SessionCore } from './m9-session-fixture';
import { allowed, ended } from './m9-tools-fixture';
import { isWork, last, tool, worker } from './work-rows-fixture';

/** `computer.frames.retentionDays`: the frames of a session, and the same pictures in the chat. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

const DAY = 24 * 3_600_000;
const png = (background: string) =>
  sharp({ create: { width: 24, height: 24, channels: 3, background } })
    .png()
    .toBuffer();

/** A reply with two pictures of the screen and one of a file, to a message with a picture. */
async function pictures(t: SessionCore) {
  const w = await worker(t, 'full-access');
  mkdirSync(w.outputDir, { recursive: true });
  const path = join(w.outputDir, 'card.png');
  writeFileSync(path, await png('blue'));

  const body = await png('red');
  const sha256 = sha256Hex(body);
  const { uploads } = t.client;
  const { uploadId } = (await uploads.begin({ name: 'mine.png', size: body.length, sha256 })).value;
  await uploads.append({ uploadId, offset: 0, bytes: body.toString('base64') });
  const { blobId: sent } = (await uploads.commit({ uploadId, sha256 })).value;
  const runId = await w.start(
    [
      tool('computer', { action: 'screenshot' }),
      tool('computer', { action: 'click', coordinate: [100, 100] }),
      tool('read_file', { path }),
      last,
    ],
    'look',
    [uploadId],
  );
  await allowed(t, runId);
  expect(await ended(t, runId)).toBe('completed');

  const session = t.row<{ id: `cus_${string}` }>(
    'SELECT id FROM computer_sessions WHERE run_id = ?',
    runId,
  );
  if (!session) throw new Error('no session');
  const stored = (name: string) =>
    t.core.db.conn
      .prepare<[string], `blb_${string}`>(
        `SELECT i.blob_id FROM tool_result_images i JOIN tool_calls c ON c.step_id = i.step_id
          WHERE c.tool_name = ? ORDER BY i.rowid`,
      )
      .pluck()
      .all(name);
  const readable = async (ids: readonly string[]) => {
    const found = await Promise.allSettled(
      ids.map((blobId) => t.client.blobs.read({ blobId, offset: 0, length: 16 })),
    );
    return found.map((read) =>
      read.status === 'fulfilled' ? 'kept' : (read.reason as { code: string }).code,
    );
  };
  return {
    ...w,
    sent,
    stored,
    readable,
    rows: async () => (await w.blocks()).filter(isWork).flatMap(({ calls }) => calls),
    /** What `computer.sessions.frames` still has. */
    async frames() {
      const query = { computerSessionId: session.id };
      const { items } = await t.client.computer.sessions.frames(query);
      return items.map(({ frame }) => frame !== null);
    },
  };
}

it('L23 §5.10: the retention lets go the picture in the chat with the frame, and nothing else', async () => {
  const t = await sessionCore();
  const p = await pictures(t);
  const screens = p.stored('computer');
  const files = p.stored('read_file');
  expect([screens.length, files.length]).toEqual([2, 1]);
  const before = await p.rows();
  expect(before.flatMap(({ frame }) => frame ?? [])).toEqual(screens);
  expect(await p.readable(screens)).toEqual(['kept', 'kept']);

  await t.client.settings.set({ key: 'computer.frames.retentionDays', value: 1 });
  t.clock.advance(2 * DAY);
  await vi.waitFor(async () => expect(await p.frames()).toEqual([false, false]), POLL);
  expect(await p.readable(screens)).toEqual(['blob.forbidden', 'blob.forbidden']);
  expect(p.stored('computer')).toEqual([]);
  // The rows stay as they are: the screen says for each that its picture is gone.
  expect(await p.rows()).toEqual(before);
  await t.client.sessions.rebuildProjection({});
  expect(await p.rows()).toEqual(before);
  expect(await p.readable(screens)).toEqual(['blob.forbidden', 'blob.forbidden']);

  // The picture of the person and the one of a file belong to the conversation.
  expect(p.stored('read_file')).toEqual(files);
  expect(await p.readable([p.sent])).toEqual(['kept']);

  // The model goes on with the text of these calls.
  expect(await ended(t, await p.start([last], 'and now'))).toBe('completed');
}, 60_000);

it('L26 §5.3: 0 days keeps the pictures as long as the conversation exists', async () => {
  const t = await sessionCore();
  const p = await pictures(t);
  const screens = p.stored('computer');
  await t.client.settings.set({ key: 'computer.frames.retentionDays', value: 0 });
  t.clock.advance(2 * DAY);
  // The daily job ran, as in the test above.
  await vi.waitFor(() => expect(p.stored('computer')).toEqual(screens), POLL);
  expect(await p.frames()).toEqual([true, true]);
  expect(await p.readable(screens)).toEqual(['kept', 'kept']);
}, 60_000);

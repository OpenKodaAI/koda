import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../../db/testing';
import type { FrameEncoder } from './encoder';
import { DEFAULT_LIMITS } from './scale';
import { createFrameStore, type Frames } from './store';
import { fakeBlobs, screen } from './testing';

const DAY = 86_400_000;
let t: MigratedTestDb;
let id: string;
let blobs: ReturnType<typeof fakeBlobs>;
let frames: Frames;
let days = 30;
let n = 0;
let running = 0;
let most = 0;
let gate: Promise<void> = Promise.resolve();

/** Ten different bytes for each picture. */
const encoder: FrameEncoder = {
  async frame(frame) {
    most = Math.max(most, (running += 1));
    await gate;
    running -= 1;
    const same = frame.format === 'encoded';
    const stored = same ? frame.data : Buffer.from(String((n += 1)).padStart(10, '0'));
    return { stored, forModel: stored, widthPx: 1, heightPx: 1, scale: 1 };
  },
  preview: async (stored) => ({ jpeg: stored, widthPx: 1, heightPx: 1 }),
  close: async () => undefined,
};
const save = (data?: Uint8Array) =>
  frames.save({
    computerSessionId: id,
    frame: data ? { format: 'encoded', data } : screen(1, 1),
    limits: DEFAULT_LIMITS,
    modelFormat: 'png',
  });
const row = () =>
  t.db.conn
    .prepare(
      'SELECT frame_count AS count, frame_bytes AS bytes FROM computer_sessions WHERE id = ?',
    )
    .get(id);

beforeEach(() => {
  t = migratedTestDb();
  const run = seedToolRun(t);
  id = t.ids.next('cus');
  t.db.write(({ conn }) =>
    conn
      .prepare(
        `INSERT INTO computer_sessions (id, kind, run_id, session_id, agent_id, driver, state,
           started_at) VALUES (?, 'browser', ?, ?, ?, 'playwright', 'active', 0)`,
      )
      .run(id, run.runId, run.sessionId, run.agentId),
  );
  days = 30;
  n = running = most = 0;
  gate = Promise.resolve();
  blobs = fakeBlobs(t.db, t.clock, t.dir);
  frames = createFrameStore({
    db: t.db,
    clock: t.clock,
    blobs,
    encoder,
    retentionDays: () => days,
    maxBytes: 100,
  });
});
afterEach(() => t.close());

describe('the pictures of a session', () => {
  it('counts what it stored and encodes one at a time', async () => {
    const saved = await Promise.all([save(), save(), save()]);
    expect(most).toBe(1);
    expect(row()).toEqual({ count: 3, bytes: 30 });
    expect(saved.every(({ stored }) => frames.kept(id, stored))).toBe(true);
    expect(frames.kept(t.ids.next('cus'), saved[0]?.stored ?? '')).toBe(false);
  });

  it('L23 AC 14: releases every second older picture above the limit and keeps the newest', async () => {
    const stored: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      stored.push((await save()).stored);
      t.clock.advance(1);
      if (i < 10) frames.thin(id);
    }
    // Exactly at the limit nothing goes.
    expect(row()).toEqual({ count: 11, bytes: 110 });
    frames.thin(id);
    expect(stored.map((blob) => frames.kept(id, blob))).toEqual(
      stored.map((_, i) => i === 10 || i % 2 === 1),
    );
    expect(row()).toEqual({ count: 11, bytes: 60 });
    expect(blobs.resolve(stored[10] ?? '')).toBeDefined();
  });

  it('takes a repeated picture as a new one, so thinning does not take what is on the screen', async () => {
    const same = Buffer.from('same-bytes');
    await save(same);
    for (let i = 0; i < 9; i += 1) {
      t.clock.advance(1);
      await save();
    }
    t.clock.advance(1);
    const newest = await save(same);
    await save(Buffer.from('eleven-byte'));
    frames.thin(id);
    t.clock.advance(1);
    expect(frames.kept(id, newest.stored)).toBe(true);
  });

  it('L23 AC 14: releases after the days of the setting, and never with 0', async () => {
    const { stored } = await save();
    const file = blobs.resolve(stored)?.path ?? '';
    expect(existsSync(file)).toBe(true);
    t.clock.advance(30 * DAY);
    expect(frames.releaseExpired()).toBe(0);
    t.clock.advance(1);
    days = 0;
    expect(frames.releaseExpired()).toBe(0);
    days = 30;
    expect(frames.releaseExpired()).toBe(1);
    expect(frames.kept(id, stored)).toBe(false);
    expect(row()).toEqual({ count: 1, bytes: 0 });
    expect(existsSync(file)).toBe(false);
  });

  it('releases the pictures of a session that went with its conversation', async () => {
    const { stored } = await save();
    days = 0;
    t.db.write(({ conn }) => conn.prepare('DELETE FROM computer_sessions').run());
    expect(frames.releaseExpired()).toBe(1);
    expect(frames.kept(id, stored)).toBe(false);
  });

  it('stores nothing for a session that ended while the worker had the picture', async () => {
    let open: () => void = () => undefined;
    gate = new Promise((resolve) => (open = resolve));
    const work = save().catch((error: { code: string }) => error.code);
    t.db.write(({ conn }) =>
      conn
        .prepare(
          "UPDATE computer_sessions SET state = 'ended', end_reason = 'hotkey', ended_at = 1",
        )
        .run(),
    );
    open();
    expect(await work).toBe('computer.ended');
    expect(row()).toEqual({ count: 0, bytes: 0 });
  });

  it('gives a preview of the last picture until the session is forgotten', async () => {
    expect(await frames.preview(id)).toBeNull();
    await save();
    t.clock.advance(5);
    await save();
    const preview = await frames.preview(id);
    expect(Buffer.from(preview?.jpeg ?? []).toString()).toBe('0000000002');
    frames.forget(id);
    expect(await frames.preview(id)).toBeNull();
  });
});

import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { AT_WORK, firedBy, type Pair, pass } from './m10-autonomy-fixture';

/** A host that is alone, and what the desktop knows of it afterwards. */

/** The runs that the host really started. */
export const startedBy = (h: Pair, id: string) =>
  firedBy(h, id).filter(({ run_id: runId }) => runId !== null);

export const automationHere = (h: Pair, id: string) =>
  h.t.db.prepare('select enabled, paused_reason from automations where id = ?').get(id) as {
    enabled: number;
    paused_reason: string | null;
  };

/**
 * What began on the host is over. A run that is still on its way would fail when days go by at once.
 */
export async function ended(h: Pair): Promise<void> {
  const working = h.host.prepare(AT_WORK).pluck();
  await expect.poll(() => (h.p.host.clock.advance(100), working.get()), { timeout: 8_000 }).toBe(0);
}

/** Hours of the host alone in which nothing may start. */
export async function quiet(h: Pair, id: string, ms: number): Promise<void> {
  const known = startedBy(h, id).length;
  await pass(h, ms);
  await new Promise((done) => setImmediate(done));
  expect(startedBy(h, id)).toHaveLength(known);
}

/** The host is put back to an older copy of its database. Nothing of it runs in between. */
export async function putBack(h: Pair, older: string): Promise<void> {
  h.p.kill();
  await h.away();
  const db = join(h.p.space, 'data/koda.db');
  for (const more of ['', '-wal', '-shm']) if (existsSync(`${db}${more}`)) rmSync(`${db}${more}`);
  copyFileSync(older, db);
}

/** A run that waits for a person is not over, and nothing of it takes a turn. */
const BUSY = `select count(*) from automation_runs a left join runs r on r.id = a.run_id
   where a.status in ('queued', 'running') and coalesce(r.status, 'queued') in ('queued', 'running')`;
/** Less than two pings, so an answer is there before the link counts as silent. */
const STEP = 20_000;
/**
 * Hours go by on both computers in steps that a link lives through. A run ends before more time
 * goes by, because its work can take the turn of an answer.
 */
export async function linked(h: Pair, ms: number): Promise<void> {
  const session = h.p.cores().current(h.p.id);
  const working = h.host.prepare(BUSY).pluck();
  for (let left = ms; left > 0; left -= STEP) {
    h.t.clock.advance(STEP);
    await pass(h, STEP, STEP);
    // Both sides have heard each other after this, however slow the computer is.
    await session!.call.hostlink.blobs.have({ ids: [] });
    if (working.get() !== 0) await h.until(() => working.get()).toBe(0);
  }
  // It is the one of the beginning, not another one after a jump.
  // Only the answer is compared: a failure would print the session, and that calls the host.
  expect(h.p.cores().current(h.p.id) === session).toBe(true);
}

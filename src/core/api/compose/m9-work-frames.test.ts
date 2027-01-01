import { afterAll, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sessionCores } from './m9-session-fixture';
import { allowed, ended } from './m9-tools-fixture';
import { isWork, last, tool, worker } from './work-rows-fixture';

/** What the row of a call on the screen shows: its kind of action and its picture (L23 §9). */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

it('L23 §9: the row of a screen action says what it does and shows the picture that the model got', async () => {
  const t = await sessionCore();
  const w = await worker(t, 'full-access');
  const runId = await w.start([
    tool('computer', { action: 'screenshot' }),
    tool('computer', { action: 'click', coordinate: [100, 100] }),
    tool('list_dir', { path: '.' }),
    last,
  ]);
  await allowed(t, runId);
  expect(await ended(t, runId)).toBe('completed');
  const rows = (await w.blocks()).filter(isWork).flatMap(({ calls }) => calls);
  expect(rows.map(({ actionClass, status }) => [actionClass, status])).toEqual([
    ['observe', 'done'],
    ['pointer', 'done'],
    [undefined, 'done'],
  ]);
  const pictures = t.core.db.conn
    .prepare<[], string>('SELECT blob_id FROM tool_result_images ORDER BY rowid')
    .pluck()
    .all();
  expect(pictures.length).toBeGreaterThan(0);
  expect(rows.flatMap(({ frame }) => frame ?? [])).toEqual(pictures);
  expect(rows[2]).not.toHaveProperty('frame');

  // The desktop reads it. It ends with the reply, as the picture of the result does.
  const blobId = pictures[0] ?? '';
  const read = () => t.client.blobs.read({ blobId, offset: 0, length: 16 });
  expect((await read()).mime).toMatch(/^image\//);
  t.core.db.conn.prepare("UPDATE messages SET status = 'deleted' WHERE run_id = ?").run(runId);
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
});

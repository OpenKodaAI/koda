import { join } from 'node:path';
import { expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { openCoreWithRestore } from '../compose';
import { createInProcessClient, fakeOsUser, openTestCore } from '../testing';

it('L14 §5.3: host startup recovers resumable receipts before intake and maintenance expires them, and old inbox items (L25 §2.2)', async ({
  onTestFinished,
}) => {
  const tmp = tempDir();
  onTestFinished(() => tmp.cleanup());
  const t = openTestCore({}, join(tmp.path, 'data'), {
    ports: { osUser: fakeOsUser({ homeDir: tmp.path }) },
  });
  onTestFinished(() => t.close());
  const { config, ports } = t.core;
  const client = createInProcessClient(t.core);
  const start = async (name: string) =>
    (await client.uploads.begin({ name, size: 4 })).value.uploadId;
  const stale = await start('stale.txt');
  const live = await start('resume.txt');
  await client.uploads.append({ uploadId: live, offset: 0, bytes: 'YWI=' });
  t.core.db.write(({ conn }) =>
    conn.prepare('update uploads_pending set expires_at=0 where id=?').run(stale),
  );
  await t.core.drain('signal', 15000);
  const core = await openCoreWithRestore(config, ports);
  onTestFinished(async () => {
    await core.drain('signal', 15000);
  });
  const receipts = () => core.db.conn.prepare('select id from uploads_pending').pluck().all();
  expect(receipts()).toEqual([live]);
  core.markReady();
  const resumed = await createInProcessClient(core).uploads.append({
    uploadId: live,
    offset: 2,
    bytes: 'Y2Q=',
  });
  expect(resumed.value.received).toBe(4);
  const items = () => core.db.conn.prepare('select id from inbox_items').pluck().all();
  core.db.write(({ conn }) => {
    conn.exec(
      `insert into inbox_items (id, kind, title_key, href, event_seq, at, read_at, created_at)
       values ('inb_1', 'finished', 'inbox.run_finished', '/inbox', 0, 0, 1, 0)`,
    );
    conn.exec(
      "update uploads_pending set expires_at=0; update jobs set run_at=0 where kind='storage.retention'",
    );
  });
  t.clock.advance(0);
  await expect.poll(receipts).toEqual([]);
  await expect.poll(items).toEqual([]);
});

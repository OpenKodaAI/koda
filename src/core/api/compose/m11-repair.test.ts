import { describe, expect, it } from 'vitest';
import { ProjectionSchema } from '@koda/contracts/entities/storage';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL, turn, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

/** What each projection holds, without the time at which it was written. */
const HELD = {
  messages: 'select id, status, ord, blocks, text, first_seq, last_seq from messages order by id',
  needs_you: 'select * from needs_you order by rowid',
  usage_hourly: 'select * from usage_hourly order by local_bucket, model_id',
  search_docs: 'select kind, entity_id, title, body from search_docs order by kind, entity_id',
};
const held = (t: Desktop) =>
  Object.fromEntries(Object.entries(HELD).map(([name, sql]) => [name, t.db.prepare(sql).all()]));

describe('L02 §2.4: every projection is built again by its owner', () => {
  it('storage.rebuildProjections brings back what the screens read', async () => {
    // The probe of the sandbox is the one of this system: without a sandbox nothing would ask.
    const t = await desktop(undefined, process.platform);
    const { conversationId } = await t.chat();
    await t.load([
      turn([{ text: 'Done.' }]),
      turn([{ toolCall: { name: 'shell', args: { command: 'touch note.txt' } } }]),
    ]);
    const send = async (text: string) =>
      (await t.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' }))
        .value.runId;
    await t.waitForRun(await send('A plain question'));
    await send('Make a note');
    const now = {
      waiting: t.db.prepare('select count(*) from needs_you').pluck(),
      runs: t.db.prepare('select status from runs order by rowid').pluck(),
    };
    // Little time goes by for each look, or a slow computer reaches the time limit of a request.
    await expect
      .poll(() => (t.clock.advance(50), [now.waiting.get(), now.runs.all()]), POLL)
      .toEqual([1, ['completed', 'waiting_approval']]);
    await t.client.search.query({ q: 'plain' });
    const before = held(t);
    for (const rows of Object.values(before)) expect(rows).not.toEqual([]);

    // The usual damage: rows that are gone or wrong while their sources are fine.
    t.db.exec(`update messages set text = 'wrong', blocks = '[]'; delete from needs_you;
      delete from usage_hourly; delete from search_docs`);
    const { value } = await t.client.storage.rebuildProjections({
      which: [...ProjectionSchema.options],
    });
    await t.waitForJob(value.jobId);
    expect(held(t)).toEqual(before);
  });
});

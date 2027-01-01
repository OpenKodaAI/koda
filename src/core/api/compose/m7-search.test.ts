import { afterEach, beforeEach, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, openTestCore } from '../testing';

const AUT = `aut_${'1'.padStart(26, '0')}`;
const RTN = `rtn_${'1'.padStart(26, '0')}`;

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core, 'local-desktop');
});
afterEach(() => t.close());

const hits = async (q: string) =>
  (await client.search.query({ q })).groups.flatMap((group) => group.items);
const titles = async (q: string) => (await hits(q)).map((hit) => hit.title);

function automation(id: string, owner: string, name: string): void {
  t.core.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into automations (id, owner_kind, name, prompt, trigger_kind, cron, tz, overlap,
           created_at, updated_at) values (?, ?, ?, 'Collect the zebra news', 'schedule',
           '0 9 * * *', 'UTC', 'skip', 0, 0)`,
      )
      .run(id, owner, name);
    t.core.feed.append(tx, [{ topic: 'automations', entityId: id, op: 'upsert' }]);
  });
}

it('L25 AC 1: KODA-n finds the task of the board first, by its key, words, labels and comments', async () => {
  for (let n = 1; n <= 12; n += 1)
    await client.tasks.create({ title: `KODA-1 comes up in task ${n.toString()}` });
  const first = await hits('KODA-1');
  expect(first[0]).toMatchObject({
    kind: 'task',
    title: 'KODA-1 comes up in task 1',
    score: 1000,
  });

  const { id } = (
    await client.tasks.create({
      title: 'Repair',
      description: 'The quokka is slow',
      labels: ['ui'],
    })
  ).value;
  expect((await hits('quokka'))[0]).toMatchObject({ entityId: id, href: `/tasks/${id}` });
  await client.tasks.comment({ id, text: 'A wombat did it' });
  expect(await titles('wombat')).toEqual(['Repair']);
  await client.tasks.update({ id, patch: { title: 'Repaired axolotl' } });
  expect(await titles('axolotl')).toEqual(['Repaired axolotl']);
});

it('L25 §2.1: an automation is found by its prompt; a routine is not indexed; a deleted one is gone', async () => {
  automation(AUT, 'workspace', 'Morning digest');
  automation(RTN, 'agent', 'Morning routine');
  expect(await titles('zebra')).toEqual(['Morning digest']);
  expect(await hits('morning')).toMatchObject([{ href: `/automations/${AUT}` }]);
  t.core.db.write((tx) => {
    tx.conn.prepare('delete from automations').run();
    t.core.feed.append(tx, [{ topic: 'automations', entityId: AUT, op: 'delete' }]);
  });
  expect(await titles('zebra')).toEqual([]);
});

it('L25 AC 18: a rebuild finds the same tasks and automations', async () => {
  automation(AUT, 'workspace', 'Zebra digest');
  await client.tasks.create({ title: 'Zebra stripes' });
  const before = await hits('zebra');
  expect(before).toHaveLength(2);
  await client.search.rebuild({});
  expect(await hits('zebra')).toEqual(before);
});

it('L25 §3.1: search.home is empty on a quiet day, and an unknown conversation is refused', async () => {
  expect(await client.search.home({})).toEqual({ needsYou: [] });
  await expect(
    client.search.inConversation({ conversationId: `cnv_${'9'.padStart(26, '0')}`, q: 'a' }),
  ).rejects.toMatchObject({ code: 'conversation.not_found' });
});

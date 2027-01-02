import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, type Desktop } from './m4-fixture';

/** "Changed outside Koda" in the inbox of a composed Core (L25 §5.2, ADR 0213). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const POLL = { timeout: 15_000 };

const notices = async (t: Desktop) =>
  (await t.client.inbox.list({ filter: 'all', showRead: true })).items.filter(
    ({ title }) => 'key' in title && title.key === 'inbox.integrity_failed',
  );

it('L25 AC 47: is one item that opens the review, and the review ends it', async () => {
  const t = await desktop();
  await t.chat('Iris', 'auto-edit');
  await t.client.guardrails.addEgressHost({
    host: 'example.org',
    class: 'fetch-only',
    scope: 'global',
  });
  expect(await notices(t)).toEqual([]);
  // Another program writes to the database while Koda is closed.
  await t.restart(false, {
    closed: (data) => {
      const db = new Database(join(data, 'koda.db'));
      db.exec("update agents set perm_mode = 'full-access' where name = 'Iris'");
      db.exec("update egress_hosts set host = 'other.test' where host = 'example.org'");
      db.close();
    },
  });
  const { resets } = (await t.client.guardrails.state({})).integrity;
  expect(new Set(resets.map(({ table }) => table))).toEqual(new Set(['agents', 'egress_hosts']));
  await expect
    .poll(() => notices(t), POLL)
    .toMatchObject([
      {
        kind: 'failed',
        read: false,
        body: { key: 'inbox.integrity_review' },
        href: '/settings/safety?show=integrity',
      },
    ]);
  await t.client.guardrails.reviewIntegrity({ reviewed: true });
  expect(await notices(t)).toEqual([]);
  // What was reviewed does not come back with the next start.
  await t.restart();
  expect(await notices(t)).toEqual([]);
});

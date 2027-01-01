import { expect, it } from 'vitest';
import { notionDesktop } from './m5-notion-client';
import { POLL } from './m4-fixture';

it('L15 AC 12 and L16 AC 37: an idle Notion account rotates before expiry and remains discoverable', async () => {
  const { clock, db, vendor, source, account, knowledge } = await notionDesktop();
  const expiry = () =>
    Number(
      db
        .prepare('select expires_at from integration_accounts where id=?')
        .pluck()
        .get(account.accountId),
    );
  const before = expiry();
  const lead = 300000;
  clock.advance(before - clock.now() - lead - 1);
  expect(vendor.oauth.refreshes).toBe(0);
  clock.advance(1);
  await expect.poll(expiry, { ...POLL, timeout: 3000 }).toBeGreaterThan(before);
  expect(vendor.oauth.refreshes).toBe(1);
  clock.advance(lead + 1);
  expect(await source()).toMatchObject({ mode: 'mcp', accountIds: [account.accountId] });
  expect(
    (await knowledge.sourceBrowse({ brand: 'notion', accountId: account.accountId })).entries,
  ).toHaveLength(1);
  expect(vendor.oauth.refreshes).toBe(1);
});

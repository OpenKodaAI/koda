import { expect } from 'vitest';
import type { Approval } from '@koda/contracts/entities/approval';
import type { KodaClient } from '@koda/contracts/rpc';
import { INBOX_SNOOZE } from '@koda/contracts/rpc/search';

/** L25 AC 13–14. The inbox hides the item while the pending approval still needs action. */
export async function checkApprovalSnooze(client: KodaClient, approval: Approval) {
  const item = async () => {
    const result = await client.inbox.list({ filter: 'needs-you' });
    return result.items.find((row) => row.kind === 'decision' && row.agentId === approval.agentId);
  };
  await expect.poll(item).toBeDefined();
  const decision = await item();
  if (!decision || !approval.expiresAt) throw new Error('expected a decision with an expiration');
  const { id } = decision;
  expect(
    (await client.needsYou.list({})).items.find((row) => row.approvalId === approval.id),
  ).toMatchObject({
    runId: approval.runId,
    expiresAt: approval.expiresAt,
  });
  expect(decision.read).toBe(false);
  const count = await client.needsYou.count({});
  const before = await client.inbox.counts({});
  expect(count.count).toBeGreaterThan(0);
  // The tab counts the unread rows that it lists (L25 §5.7).
  const listed = await client.inbox.list({ filter: 'needs-you', showRead: false, limit: 100 });
  expect(before.needsYou).toBe(listed.items.length);
  const until = new Date(Date.parse(approval.requestedAt) + INBOX_SNOOZE.maxMs).toISOString();
  const snoozed = await client.inbox.snooze({ id, until });
  expect(snoozed.value.until).toBe(approval.expiresAt);
  expect(await item()).toBeUndefined();
  expect(await client.needsYou.count({})).toEqual(count);
  expect(await client.inbox.counts({})).toMatchObject({
    all: before.all - 1,
    needsYou: before.needsYou - 1,
  });
  expect((await client.inbox.unsnooze({ id })).value.ok).toBe(true);
  expect(await item()).toMatchObject({ id, read: false });
  expect(await client.inbox.counts({})).toEqual(before);
}

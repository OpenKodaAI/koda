import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';

/** L01 §3.3, L25 §3 and L26 §3 on an onboarded workspace with no pending approvals. */
export async function checkSupport(client: KodaClient): Promise<void> {
  const info = await client.system.info({});
  expect(info).toMatchObject({ contractVersion: CONTRACT_VERSION, safeMode: false });
  expect((await client.system.leaveSafeMode({})).value).toEqual({ ok: true });
  expect(await client.app.about({})).toMatchObject({
    contractVersion: CONTRACT_VERSION,
    dataDir: info.dataDir,
  });
  await expect(client.app.revealPath({ which: 'logs' })).rejects.toMatchObject({
    code: 'core.no_host',
  });
  const profile = await client.profile.get({});
  expect((await client.profile.clearAvatar({})).value).toMatchObject({ name: profile.name });
  expect(await client.profile.get({})).not.toHaveProperty('avatarUrl');
  expect((await client.search.rebuild({})).value).toEqual({ ok: true });

  const id = 'inb_01JM0CK00000000000000000ZZ';
  expect(await client.inbox.list({ filter: 'all' })).toEqual({ items: [], nextCursor: null });
  expect(await client.inbox.counts({})).toEqual({
    all: 0,
    needsYou: 0,
    mentions: 0,
    finished: 0,
    failed: 0,
  });
  expect(await client.inbox.latest({})).toEqual([]);
  expect((await client.inbox.markRead({ ids: [id], read: true })).value.ok).toBe(true);
  expect((await client.inbox.markAllRead({ filter: 'all' })).value.ok).toBe(true);
  await expect(client.inbox.snooze({ id })).rejects.toMatchObject({ code: 'rpc.not_found' });
  await expect(client.inbox.unsnooze({ id })).rejects.toMatchObject({ code: 'rpc.not_found' });
}

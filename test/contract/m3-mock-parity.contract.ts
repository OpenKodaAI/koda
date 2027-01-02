import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { resolveExpired } from './m3-expired-approval';
import { approvalKey, chatHref } from '../../src/core/inbox/producers/keys';
import { STATUS_COALESCE_MS } from '../../src/core/status/service';
import { loadMockCore } from './transport';
import { validatingClient } from './validating-client';

/**
 * Parity of the mock Core with the real one on what the status bar and the pending card read
 * (adv-m3 renderer #27): the `needsYou.list` keys, titles and hrefs the Core projects
 * (`core/inbox/producers/keys.ts`, `core/api/compose/needs-you.ts`), its `limit`/`cursor` paging
 * (`core/inbox/needs-you/queries.ts`) and the 250 ms coalescing of `status.watch` (L22 §3.2). The
 * expected values come from the real Core's own functions, so the two cannot drift silently.
 */

interface Mock {
  createMockCore(options: { params: URLSearchParams }): { client: KodaClient; dispose(): void };
  fixtureId(prefix: string, slug: string): string;
  MOCK_STATUS_COALESCE_MS: number;
}

let keys = 0;
const key = () => `01JM0CK${String(++keys).padStart(19, '0')}`;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function ask(mock: Mock, client: KodaClient, slug: string) {
  await client.sessions.send({
    conversationId: mock.fixtureId('cnv', slug) as `cnv_${string}`,
    text: 'fixture:writeNeedsApproval',
    uploadIds: [],
    delivery: 'queue',
    idempotencyKey: key(),
  });
  await vi.advanceTimersByTimeAsync(10_000);
}

async function boot(params = 'live=off') {
  const mock = (await loadMockCore()) as unknown as Mock;
  const core = mock.createMockCore({ params: new URLSearchParams(params) });
  const { client } = validatingClient(core.client, 'mock');
  return { mock, client, core };
}

describe('the mock Core projects needs-you rows like the real Core', () => {
  it.each(['retry', 'continueWithout'] as const)(
    'L09 AC 16: %s after a live deadline',
    async (action) => {
      const { mock, client, core } = await boot();
      try {
        await ask(mock, client, 'dm-sage');
        const [approval] = (await client.approvals.list({ kind: 'tool' })).items;
        if (!approval?.expiresAt) throw new Error('expected a pending tool approval');
        await vi.advanceTimersByTimeAsync(
          Date.parse(approval.expiresAt) - Date.parse(approval.requestedAt),
        );
        const check = await resolveExpired(client, approval, action);
        await vi.advanceTimersByTimeAsync(15_000);
        await check();
      } finally {
        core.dispose();
      }
    },
  );

  it('keys a blocking approval by its run, says in words what it asks, links to the message', async () => {
    const { mock, client, core } = await boot();
    await ask(mock, client, 'dm-sage');
    const approval = (await client.approvals.list({ state: 'pending' })).items[0];
    if (!approval) throw new Error('the approval fixture asks');
    const rows = (await client.needsYou.list({})).items;
    const row = rows.find((one) => one.approvalId === approval.id);
    if (!row) throw new Error('the pending approval is on the needs-you list');

    expect(row.key).toBe(
      approvalKey({ id: approval.id, blocking: approval.blocking, runId: approval.runId } as never),
    );
    // Never the name of the tool (L25 §5.2.2).
    expect(row.title).toMatchObject({
      key: 'inbox.decision.change',
      params: { title: approval.target },
    });
    expect(row.href).toBe(chatHref(approval.conversationId, approval.messageId));
    expect(row.href).toContain('?message=');
    core.dispose();
  });

  it('pages with limit and cursor in (pendingSince, key) order, ending with a null cursor', async () => {
    const { mock, client, core } = await boot();
    await ask(mock, client, 'dm-sage');
    await ask(mock, client, 'dm-nova');
    const all = (await client.needsYou.list({})).items;
    expect(all.length).toBeGreaterThanOrEqual(2);
    const order = [...all].sort(
      (a, b) => Date.parse(a.pendingSince) - Date.parse(b.pendingSince) || (a.key < b.key ? -1 : 1),
    );
    expect(all.map((row) => row.key)).toEqual(order.map((row) => row.key));

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < all.length + 1; page += 1) {
      const result = await client.needsYou.list({ limit: 1, ...(cursor ? { cursor } : {}) });
      expect(result.items.length).toBeLessThanOrEqual(1);
      seen.push(...result.items.map((row) => row.key));
      if (result.nextCursor === null) break;
      // The Core's cursor: base64url of `[pendingSince as epoch ms, key]`.
      const decoded: unknown = JSON.parse(Buffer.from(result.nextCursor, 'base64url').toString());
      expect(decoded).toEqual([expect.any(Number), expect.any(String)]);
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(all.map((row) => row.key));
    core.dispose();
  });

  it('refuses a cursor it did not issue, like the Core', async () => {
    const { client, core } = await boot();
    await expect(client.needsYou.list({ cursor: 'not-a-cursor' })).rejects.toMatchObject({
      code: 'rpc.invalid_input',
    });
    core.dispose();
  });
});

describe('the mock Core coalesces status like the real one', () => {
  it('uses the same window as the Core (250 ms, L22 §3.2)', async () => {
    const mock = (await loadMockCore()) as unknown as Mock;
    expect(mock.MOCK_STATUS_COALESCE_MS).toBe(STATUS_COALESCE_MS);
    expect(STATUS_COALESCE_MS).toBe(250);
  });
});

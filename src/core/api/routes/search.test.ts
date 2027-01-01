import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { createInProcessClient } from '../client';
import { openTestCore } from '../testing';

/** `search.*` and `inbox.*` as the composed Core serves them (P6 block of `compose.ts`). */

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => t?.close());

function open(scopes: ('read' | 'chat')[] = []) {
  t = openTestCore({}, undefined, { guards: { scopes: { scopesOf: () => scopes } } });
  return t;
}

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error).code;
  }
}

describe('search and inbox over RPC (L25 §3)', () => {
  it('answers from an empty workspace without invented data', async () => {
    const client = createInProcessClient(open().core);
    await expect(client.search.query({ q: 'anything' })).resolves.toEqual({ groups: [] });
    await expect(client.search.query({ q: '"NEAR(*' })).resolves.toEqual({ groups: [] });
    await expect(client.inbox.counts({})).resolves.toEqual({
      all: 0,
      needsYou: 0,
      mentions: 0,
      finished: 0,
      failed: 0,
    });
    await expect(client.inbox.list({ filter: 'all' })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    await expect(client.inbox.latest({})).resolves.toEqual([]);
    await expect(client.inbox.markAllRead({ filter: 'all' })).resolves.toMatchObject({
      value: { ok: true },
    });
    expect(await code(client.inbox.snooze({ id: 'inb_01JF0000000000000000000000' }))).toBe(
      'rpc.not_found',
    );
    await expect(client.search.rebuild({})).resolves.toMatchObject({ value: { ok: true } });
    // Without P4's directory no agent exists: a DM cannot be invented.
    expect(
      await code(
        client.conversations.create({ kind: 'dm', agentIds: ['agt_01JF0000000000000000000000'] }),
      ),
    ).toBe('agent.not_found');
  });

  it('keeps search.rebuild local-only and serves queries to a device with read scope', async () => {
    const device = createInProcessClient(
      open(['read']).core,
      'device:dev_01JF0000000000000000000000',
    );
    expect(await code(device.search.rebuild({}))).toBe('rpc.forbidden');
    expect(await code(device.search.query({ q: 'x' }))).toBe('ok');
    expect(await code(device.inbox.counts({}))).toBe('ok');
  });
});

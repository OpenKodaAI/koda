import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { FeedFrame, KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { SCHEMA_HEAD } from '../db/testing';
import { createInProcessClient } from './client';
import { openTestCore } from './testing';

let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
beforeEach(() => {
  t = openTestCore();
  client = createInProcessClient(t.core);
});
afterEach(() => t.close());

async function failure(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

describe('system procedures', () => {
  it('advertises exactly the attached Code and runtime methods and excludes absent handlers', async () => {
    t.close();
    const calls: string[] = [];
    t = openTestCore({}, undefined, {
      facades: {
        code: {
          listHosts: (_, caller) => {
            calls.push(caller.principal);
            return [];
          },
        },
        runtimes: { list: () => [] },
        subscription: { subscriptionOptions: () => [] },
      },
      guards: { scopes: { scopesOf: () => ['read', 'manage'] } },
    });
    const local = createInProcessClient(t.core);
    const hello = await local.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    });
    expect(hello.capabilities.filter((c) => c.endsWith('@0.7')).sort()).toEqual([
      'code.listHosts@0.7',
      'providers.subscriptionOptions@0.7',
      'runtimes.list@0.7',
    ]);
    await expect(local.providers.subscriptionOptions({})).resolves.toEqual([]);
    await expect(local.runtimes.list({})).resolves.toEqual([]);
    expect((await failure(local.code.listRepos({}))).code).toBe('rpc.not_found');
    const principal = 'device:dev_01JF0000000000000000000000';
    const remote = createInProcessClient(t.core, principal);
    await expect(remote.code.listHosts({})).resolves.toEqual([]);
    expect(calls).toEqual([principal]);
    const repoId = 'rep_01JF0000000000000000000000';
    expect((await failure(remote.code.getRepo({ repoId, preview: true }))).code).toBe(
      'rpc.forbidden',
    );
    expect((await failure(remote.providers.subscriptionOptions({}))).code).toBe('rpc.forbidden');
    const id = 'trm_01JF0000000000000000000000';
    // The terminals ask by themselves (L20 §5.13.2), and this Core has none.
    expect((await failure(remote.code.restartTerminal({ id }))).code).toBe('rpc.not_found');
    expect((await failure(remote.code.createTerminal({ cols: 80, rows: 24 }))).code).toBe(
      'rpc.not_found',
    );
  });
  it('ping echoes the nonce with the clock time', async () => {
    await expect(client.system.ping({ nonce: 'abc' })).resolves.toEqual({
      ok: true,
      nonce: 'abc',
      at: '2026-01-01T00:00:00.000Z',
    });
  });

  it('info reports versions, data dir and schema head', async () => {
    await expect(client.system.info({})).resolves.toEqual({
      coreVersion: '9.9.9-test',
      contractVersion: CONTRACT_VERSION,
      dataDir: t.dataDir,
      schemaHead: SCHEMA_HEAD,
      platform: 'linux',
      node: '22.0.0',
      safeMode: false,
    });
  });

  it('boot returns hello with the principal from the channel', async () => {
    const { hello } = await client.system.boot({});
    expect(hello).toMatchObject({
      contractVersion: CONTRACT_VERSION,
      coreEpoch: 1,
      changeSeqHead: 0,
      principal: 'local-desktop',
      safeMode: false,
    });
    expect(hello.instanceId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(hello.capabilities).toContain('feed.changes@0.1');
  });

  it('advertises only the procedures it serves, not the stubs (L01 §5.9)', async () => {
    const { hello } = await client.system.boot({});
    expect(hello.capabilities.slice(0, 16)).toEqual([
      'system.ping@0.1',
      'system.info@0.1',
      'system.hello@0.2',
      'system.boot@0.1',
      'system.health@0.2',
      'system.activity@0.2',
      'system.leaveSafeMode@0.2',
      'system.permissions.list@0.12',
      'system.permissions.request@0.12',
      'system.v1.version@0.2',
      'system.v1.metrics@0.2',
      // M3 (V): the frozen run procedures of `system.v1`.
      'system.v1.listRuns@0.4',
      'system.v1.stopRuns@0.4',
      'feed.changes@0.1',
      'streams.cancel@0.2',
      'streams.ack@0.2',
    ]);
    // Composed modules are advertised; stubs are not.
    for (const path of [
      'settings.all',
      'conversations.list',
      'search.query',
      'agents.list',
      'app.storageStats',
      'storage.stats',
      'storage.recount',
      'storage.wipe',
      'jobs.watch',
      'vault.status',
      'secrets.list',
    ]) {
      expect(hello.capabilities).toContain(`${path}@0.2`);
    }
    expect(hello.capabilities).toContain('storage.importAgents@0.2');
  });

  it('rejects invalid input with rpc.invalid_input, naming the path but not the value (L01 §10.12)', async () => {
    const secret = 'x'.repeat(65);
    const error = await failure(client.system.ping({ nonce: secret }));
    expect(error.code).toBe('rpc.invalid_input');
    expect(error.detail).toContain('nonce');
    expect(JSON.stringify(error.toJSON())).not.toContain(secret);

    const unknownKey = await failure(
      client.system.info({ extra: 1 } as unknown as Record<string, never>),
    );
    expect(unknownKey.code).toBe('rpc.invalid_input');
  });

  it('refuses local-only procedures to remote principals before running them (L01 §10.11)', async () => {
    t.close();
    t = openTestCore({}, undefined, { guards: { scopes: { scopesOf: () => ['read'] } } });
    const device = createInProcessClient(t.core, 'device:dev_01JF0000000000000000000000');
    expect((await failure(device.system.info({}))).code).toBe('rpc.forbidden');
    const input = { url: 'https://img.example/a.png' };
    expect((await failure(device.media.blockedRedirect(input))).code).toBe('rpc.forbidden');
    await expect(device.system.ping({})).resolves.toMatchObject({ ok: true });
    const webhook = createInProcessClient(t.core, 'webhook:aut_01JF0000000000000000000000');
    expect((await failure(webhook.system.ping({}))).code).toBe('rpc.forbidden');
  });
});

describe('feed.changes', () => {
  async function take(iterator: AsyncIterator<FeedFrame>, count: number): Promise<FeedFrame[]> {
    const frames: FeedFrame[] = [];
    while (frames.length < count) {
      const next = await iterator.next();
      if (next.done) break;
      frames.push(next.value);
    }
    return frames;
  }

  it('streams existing items, then new commits, and resumes from a cursor', async () => {
    t.core.settings.set('a', 1, 'system');
    const stream = await client.feed.changes({ after: 0 });
    const [first] = await take(stream, 1);
    expect(first).toEqual({
      type: 'items',
      cursor: 1,
      items: [{ seq: 1, topic: 'settings', entityId: 'a', op: 'upsert' }],
    });

    const pending = take(stream, 1);
    t.core.settings.set('b', 2, 'system');
    expect(await pending).toEqual([
      {
        type: 'items',
        cursor: 2,
        items: [{ seq: 2, topic: 'settings', entityId: 'b', op: 'upsert' }],
      },
    ]);
    await stream.return?.();

    t.core.settings.set('c', 3, 'system');
    const resumed = await client.feed.changes({ after: 2 });
    expect(await take(resumed, 1)).toEqual([
      {
        type: 'items',
        cursor: 3,
        items: [{ seq: 3, topic: 'settings', entityId: 'c', op: 'upsert' }],
      },
    ]);
    await resumed.return?.();
  });

  it('answers resync when the cursor was pruned, then continues from the head', async () => {
    for (const key of ['a', 'b', 'c']) t.core.settings.set(key, 1, 'system');
    t.clock.advance(25 * 60 * 60 * 1000);
    t.core.feed.prune({ keepNewest: 1 });
    // The day boundary also publishes (budget rollover, L09 §5.13): read the head, do not assume it.
    const head = t.core.feed.head();
    expect(head).toBeGreaterThanOrEqual(3);
    const stream = await client.feed.changes({ after: 0 });
    expect(await take(stream, 1)).toEqual([{ type: 'resync', head }]);
    const pending = take(stream, 1);
    t.core.settings.set('d', 1, 'system');
    expect((await pending)[0]).toMatchObject({ type: 'items', cursor: head + 1 });
    await stream.return?.();
  });

  it('ends the server generator when the client aborts', async () => {
    const controller = new AbortController();
    const stream = await client.feed.changes({ after: 0 }, { signal: controller.signal });
    const pending = stream.next();
    controller.abort();
    const settled = await pending.catch(() => ({ done: true as const, value: undefined }));
    expect(settled.done).toBe(true);
  });
});

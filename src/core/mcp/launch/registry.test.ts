import { setImmediate as tick } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { timed } from '../../../../test/fixtures/m5-workload';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { desktop } from '../../../../test/fixtures/mcp-launch/testing';

const day = 86_400_000;
const input = { query: 'tools', cursor: 'second' };
const page = {
  items: Array.from({ length: 30 }, (_, i) => ({
    name: 'tool-' + i,
    description: 'Local entry',
    version: '1.0.0',
    packages: [{ registryType: 'npm', identifier: 'demo', transport: 'stdio' }],
    remotes: [],
  })),
  nextCursor: 'third',
};
const updated = { ...page.items[0], version: '2.0.0' };
const reply = () => Response.json({ servers: [{ server: updated }] });

async function setup() {
  const h = await harness();
  h.db.conn
    .prepare('INSERT INTO mcp_registry_cache VALUES(?,?,?,?)')
    .run(input.query, input.cursor, JSON.stringify(page), h.clock.now());
  const read = (signal?: AbortSignal) => h.m.searchRegistry(input, { ...desktop, signal });
  return { ...h, read, send: h.transport.send };
}

it.runIf(process.env['KODA_INTEGRATION_BENCH'] === 'local')(
  'L15 §8 measures an offline 30-entry cached registry page',
  async ({ onTestFinished, annotate }) => {
    const h = await setup();
    onTestFinished(h.cleanup);
    const registry = await timed(h.read);
    expect(h.send).not.toHaveBeenCalled();
    await annotate(JSON.stringify({ registry }));
  },
);

it('L15 AC 20 returns a fresh page and age without a transport request', async ({
  onTestFinished,
}) => {
  const h = await setup();
  onTestFinished(h.cleanup);
  h.clock.advance(day - 1);
  expect(await h.read()).toEqual({ ...page, ageMs: day - 1 });
  expect(h.send).not.toHaveBeenCalled();
});

it('L15 AC 20 serves an expired page before a single pending refresh and validates its replacement', async ({
  onTestFinished,
}) => {
  const h = await setup();
  onTestFinished(h.cleanup);
  h.clock.advance(day);
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  h.send.mockReturnValue(pending);
  const read = Promise.all([h.read(), h.read()]);
  try {
    const stale = { ...page, ageMs: day };
    expect(await Promise.race([read, tick('blocked')])).toEqual([stale, stale]);
    expect(h.send).toHaveBeenCalledTimes(1);
  } finally {
    release(reply());
    await read;
  }
  await tick();
  expect(await h.read()).toEqual({ items: [updated], nextCursor: null, ageMs: 0 });
});

it('L15 AC 20 preserves cached content on invalid responses, cancellation and shutdown', async ({
  onTestFinished,
}) => {
  const h = await setup();
  onTestFinished(h.cleanup);
  h.clock.advance(day + 1);
  const stale = { ...page, ageMs: day + 1 };
  h.send.mockResolvedValueOnce(Response.json({ servers: [{ server: { name: 'incomplete' } }] }));
  expect(await h.read()).toEqual(stale);
  await tick();
  const caller = new AbortController();
  h.send.mockImplementationOnce(async () => {
    caller.abort();
    return reply();
  });
  expect(await h.read(caller.signal)).toEqual(stale);
  await tick();
  await expect(h.read(caller.signal)).rejects.toMatchObject({ code: 'rpc.cancelled' });
  let drained = false;
  h.send.mockImplementationOnce(
    (req: Request) =>
      new Promise<Response>((resolve) => {
        req.signal.addEventListener('abort', async () => {
          await tick();
          drained = true;
          resolve(reply());
        });
      }),
  );
  expect(await h.read()).toEqual(stale);
  await h.m.close();
  expect(drained).toBe(true);
  expect(h.db.conn.prepare('SELECT payload_json FROM mcp_registry_cache').pluck().get()).toEqual(
    JSON.stringify(page),
  );
  await expect(h.read()).rejects.toMatchObject({ code: 'rpc.cancelled' });
});

it('L15 AC 20 rejects invalid local pages and isolates failed misses by cursor', async ({
  onTestFinished,
}) => {
  const h = await setup();
  onTestFinished(h.cleanup);
  h.db.conn.prepare("UPDATE mcp_registry_cache SET payload_json='{}'").run();
  h.send.mockRejectedValue(new Error('offline'));
  await expect(h.read()).rejects.toMatchObject({ code: 'mcp.registry_unreachable' });
  await expect(h.m.searchRegistry({ query: input.query }, desktop)).rejects.toMatchObject({
    code: 'mcp.registry_unreachable',
  });
  h.send.mockResolvedValueOnce(reply());
  expect(await h.read()).toEqual({ items: [updated], nextCursor: null, ageMs: 0 });
});

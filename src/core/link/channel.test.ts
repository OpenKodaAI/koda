import { eventIterator, oc } from '@orpc/contract';
import { implement, type AnyRouter } from '@orpc/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { hostServesContract } from '@koda/contracts/link';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { createLogger, FakeClock, KodaError, memorySink } from '../kernel';
import { BadAnswer, linkClient, openChannel, serveLink } from './index';
import { wirePair, type WirePair } from './testing';

const open: WirePair[] = [];
afterEach(() => {
  for (const pair of open.splice(0)) pair.close();
});

async function linked() {
  const clocks = { desktop: new FakeClock(1_000), host: new FakeClock(1_000) };
  const pair = await wirePair(clocks);
  open.push(pair);
  const desktop = openChannel(pair.desktop, clocks.desktop);
  const host = openChannel(pair.host, clocks.host);
  const sink = memorySink();
  const logger = createLogger({ clock: clocks.host, sinks: [sink], level: 'debug' });
  const call = linkClient(desktop, hostServesContract, {
    clock: clocks.desktop,
    gone: 'host.offline',
  });
  const serve = (router: object) =>
    serveLink(host, router as AnyRouter, { clock: clocks.host, logger });
  return { ...pair, clocks, near: desktop, far: host, call, serve, records: sink.records };
}
const os = implement(hostServesContract);
const BLOB = `blb_${'a'.repeat(64)}`;

describe('calls over a link', () => {
  it('L24b §5.14: both sides call each other over one connection', async () => {
    const { call, serve, near, far, clocks } = await linked();
    const chunk = new Uint8Array([0, 255, 17]);
    serve({
      hostlink: { blobs: { read: os.hostlink.blobs.read.handler(() => ({ chunk, final: true })) } },
    });
    // The same path the other way round. The flag of a message keeps the two apart.
    const back = linkClient(far, hostServesContract, {
      clock: clocks.host,
      gone: 'core.unavailable',
    });
    serveLink(
      near,
      {
        hostlink: {
          blobs: { have: os.hostlink.blobs.have.handler(({ input }) => ({ missing: input.ids })) },
        },
      },
      {
        clock: clocks.desktop,
        logger: createLogger({ clock: clocks.desktop, sinks: [] }),
      },
    );
    const [read, have] = await Promise.all([
      call.hostlink.blobs.read({ id: BLOB, offset: 0, length: 3 }),
      back.hostlink.blobs.have({ ids: [BLOB] }),
    ]);
    expect(read).toEqual({ chunk, final: true });
    expect(have).toEqual({ missing: [BLOB] });
  });

  it('carries the error of the other side, and no text of a sensitive call', async () => {
    const { call, serve, records } = await linked();
    const fail = () => {
      throw new KodaError('host.disk_full', {
        params: { free: 12 },
        detail: '/home/ada/secret.txt',
      });
    };
    serve({
      hostlink: {
        killSwitch: os.hostlink.killSwitch.handler(fail),
        blobs: { read: os.hostlink.blobs.read.handler(fail) },
      },
    });
    for (const asked of [
      call.hostlink.killSwitch({ engaged: true }),
      call.hostlink.blobs.read({ id: BLOB, offset: 0, length: 3 }),
    ])
      await expect(asked).rejects.toMatchObject({
        code: 'host.disk_full',
        messageRef: { params: { free: 12 } },
        detail: undefined,
      });
    expect(records.filter(({ msg }) => msg === 'link call')).toHaveLength(2);
    expect(JSON.stringify(records)).not.toContain('secret.txt');
  });

  it('L24b §3.2: an answer in time or `rpc.timeout`', async () => {
    const { call, serve, clocks } = await linked();
    const asked = vi.fn();
    serve({
      hostlink: {
        killSwitch: os.hostlink.killSwitch.handler(({ signal }) => {
          asked();
          return new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(new Error())),
          );
        }),
      },
    });
    const answer = call.hostlink.killSwitch({ engaged: true });
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    clocks.desktop.advance(LINK_LIMITS.callTimeoutMs);
    await expect(answer).rejects.toMatchObject({ code: 'rpc.timeout' });
  });

  it('L24b §5.14: an answer that the contract does not allow is refused', async () => {
    const { call, serve } = await linked();
    const loose = oc.output(z.any());
    serve({
      hostlink: {
        killSwitch: implement({ x: loose }).x.handler(() => ({ ok: true, pausedRunIds: ['x'] })),
        sessions: {
          watch: implement({ x: oc.output(eventIterator(z.any())) }).x.handler(async function* () {
            yield { type: 'item', data: { changeSeq: -1 } };
          }),
        },
      },
    });
    await expect(call.hostlink.killSwitch({ engaged: true })).rejects.toBeInstanceOf(BadAnswer);
    const items = await call.hostlink.sessions.watch({ after: 0 });
    await expect(items.next()).rejects.toThrow();
  });

  it('a call in flight ends with the link, and a later one does not start', async () => {
    const { call, serve, host } = await linked();
    const asked = vi.fn(() => new Promise<never>(() => undefined));
    serve({ hostlink: { killSwitch: os.hostlink.killSwitch.handler(asked) } });
    const answer = call.hostlink.killSwitch({ engaged: true });
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    host.cut();
    await expect(answer).rejects.toMatchObject({ code: 'host.offline' });
    await expect(call.hostlink.killSwitch({ engaged: true })).rejects.toMatchObject({
      code: 'host.offline',
    });
  });

  it('L24b §5.14: a message over the limit fails its own call only', async () => {
    const { call, serve } = await linked();
    const text = 'x'.repeat(LINK_LIMITS.messageBytes + 70_000);
    serve({
      hostlink: {
        workers: { result: os.hostlink.workers.result.handler(() => ({ ok: true as const })) },
        usage: { after: os.hostlink.usage.after.handler(() => ({ rows: [text], cursor: null })) },
      },
    });
    const callId = 'c'.repeat(16);
    const workerRunId = `run_${'0'.repeat(26)}`;
    await expect(
      call.hostlink.workers.result({ callId, workerRunId, result: text }),
    ).rejects.toMatchObject({ code: 'rpc.payload_too_large' });
    await expect(call.hostlink.usage.after({ limit: 1 })).rejects.toMatchObject({
      code: 'rpc.payload_too_large',
    });
    await expect(
      call.hostlink.workers.result({ callId, workerRunId, result: 'small' }),
    ).resolves.toEqual({ ok: true });
  });
});

describe('the life of a link', () => {
  /** The pongs come over a real socket, so each step waits for them. */
  async function pass(clock: FakeClock, seconds: number) {
    for (let at = 0; at < seconds; at += 5) {
      clock.advance(5_000);
      await new Promise((resolve) => setImmediate(resolve));
      await vi.waitFor(() => undefined);
    }
  }

  it('L24b §5.14: 45 s without an answer end it', async () => {
    const { near, clocks, freeze, call } = await linked();
    const pong = vi.fn();
    near.onPong(pong);
    clocks.desktop.advance(15_000);
    await vi.waitFor(() => expect(pong).toHaveBeenCalledTimes(1));
    clocks.desktop.advance(15_000);
    await vi.waitFor(() => expect(pong).toHaveBeenCalledTimes(2));
    expect(await near.answers(5_000)).toBe(true);

    freeze();
    const dead = near.answers(5_000);
    clocks.desktop.advance(5_000);
    expect(await dead).toBe(false);
    await pass(clocks.desktop, 55);
    expect(await near.closed).toBe(1006);
    await expect(call.hostlink.killSwitch({ engaged: true })).rejects.toMatchObject({
      code: 'host.offline',
    });
  });

  it('ends a connection that does not keep to the frames', async () => {
    const { desktop, far } = await linked();
    desktop.send('{"id":1}');
    expect(await far.closed).toBe(1008);
  });
});

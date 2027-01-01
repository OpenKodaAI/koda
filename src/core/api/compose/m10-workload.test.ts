import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished } from 'vitest';
import { Transport } from '@koda/noise';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sample } from '../../../../test/fixtures/timing';
import { connected, type Phone } from '../../../../test/fixtures/m10-remote-phone';
import { toThisComputer } from '../../../../test/fixtures/m10-remote-relay';
import { desktopFixture, turn, upload, type Desktop } from './m4-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';
import { relayOf } from './m10-relay-fixture';
import { remoteOf, type devicesAt } from './m10-remote-fixture';

/**
 * Run with KODA_REMOTE_BENCH=local. The workloads of M10 (its breakdown, section 5): the handshake of
 * a phone and what the encryption costs (L24 §8), the copy of 1,000 events of a host and the start of
 * a run with 5 MiB of files. SSH and the phone's page have their numbers in L27 (B26, B20).
 */

const local = process.env['KODA_REMOTE_BENCH'] === 'local';
const start = () => startFakeProviderServer([...defaultRoutes]);
const say = (name: string, facts: object) => {
  console.warn(`[remote] ${name}`, JSON.stringify(facts));
};

/** The longest time in which the thread answered nobody. */
async function stall<T>(work: () => Promise<T>) {
  const delay = monitorEventLoopDelay({ resolution: 5 });
  delay.enable();
  const before = performance.now();
  const value = await work();
  const took = performance.now() - before;
  delay.disable();
  return { value, took: Math.round(took), longest: Math.round(delay.max / 1e6) };
}

/** What both ends spend in the cipher, against the processor time of the whole program. */
async function encryption(work: () => Promise<unknown>) {
  let spent = 0;
  const real = { send: Transport.prototype.send, receive: Transport.prototype.receive };
  const timed = <A extends unknown[], R>(run: (this: Transport, ...args: A) => R) =>
    function (this: Transport, ...args: A): R {
      const from = performance.now();
      try {
        return run.apply(this, args);
      } finally {
        spent += performance.now() - from;
      }
    };
  Transport.prototype.send = timed(real.send);
  Transport.prototype.receive = timed(real.receive);
  onTestFinished(() => void Object.assign(Transport.prototype, real));
  const before = process.cpuUsage();
  await work();
  const { user, system } = process.cpuUsage(before);
  Object.assign(Transport.prototype, real);
  const all = (user + system) / 1_000;
  return { cipherMs: Math.round(spent), programMs: Math.round(all), share: spent / all };
}

describe.runIf(local)('the way in of a phone', { timeout: 170_000 }, () => {
  const desktop = desktopFixture(start, undefined, undefined, undefined, () => ({
    remote: { relayConnect: toThisComputer },
  }));

  async function measure(name: string, t: Desktop, at: ReturnType<typeof devicesAt>) {
    const { key } = await at.pair(['read', 'chat']);
    let last: Phone | undefined;
    const connects = await sample(
      100,
      async () => (last = await connected(at.options(key))),
      // The Core keeps three connections of one phone at most, and it has to see that this one ended.
      async () => {
        last?.ws.terminate();
        await last?.ended;
        await sleep(20);
        t.clock.advance(1_000);
      },
    );
    say(`handshake, ${name}`, connects);
    const { client } = await at.open(key);
    // A phone may send so many messages in a minute, and the clock of the Core stands still.
    const read = () => {
      t.clock.advance(100);
      return client.agents.list({});
    };
    const reads = await sample(200, read);
    const cost = await encryption(async () => {
      for (let n = 0; n < 500; n += 1) await read();
    });
    say(`500 reads, ${name}`, { ...cost, one: reads });
  }

  it('at a direct address', async () => {
    const t = await desktop();
    for (const agent of ['Rune', 'Sol', 'Vega']) await t.chat(agent);
    await measure('direct', t, await remoteOf(t));
  });

  it('through the relay', async () => {
    const t = await desktop();
    for (const agent of ['Rune', 'Sol', 'Vega']) await t.chat(agent);
    await measure('relay', t, await relayOf(t));
  });
});

describe.runIf(local)('a host', { timeout: 170_000 }, () => {
  const pair = mirrorPair(start);

  it('copies 1,000 events that came while the desktop was away', async () => {
    const h = await pair();
    const { rev, limits } = await h.t.client.agents.get({ id: h.agentId });
    const patch = { limits: { ...limits, maxSteps: 400 } };
    await h.t.client.agents.update({ id: h.agentId, rev, patch });
    // The same call again and again would end the run.
    const look = (n: number) => ({
      toolCall: { name: 'list_dir', args: { path: `.${'/.'.repeat(n)}` } },
    });
    const steps = Array.from({ length: 200 }, (_, n) => turn([look(n + 1)]));
    await h.load([turn([{ ...look(0), delayMs: 5_000 }]), ...steps, said('Done')]);
    const conversationId = await h.talk();
    const { runId } = await h.send(conversationId, 'Look around');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'running' });
    await h.away();
    const ended = () => {
      h.p.host.clock.advance(50);
      return h.hostRunsOf(runId!);
    };
    await expect
      .poll(ended, { timeout: 120_000, interval: 20 })
      .not.toMatchObject([{ status: 'running' }]);
    say('the run on the host', h.hostRunsOf(runId!)[0] ?? {});
    const before = h.logs(conversationId);
    const copy = await stall(async () => {
      await h.back();
      const linked = performance.now();
      await h.until(() => h.logs(conversationId).here.length).toBe(before.there.length);
      return performance.now() - linked;
    });
    say('mirror', {
      events: before.there.length - before.here.length,
      afterTheLinkMs: Math.round(copy.value),
      withTheLinkMs: copy.took,
      longestStallMs: copy.longest,
    });
    expect(h.logs(conversationId).here).toEqual(before.there);
  });

  it('starts a run with 5 MiB of new files', async () => {
    const h = await pair();
    await h.load([said('Read')]);
    const conversationId = await h.talk();
    const files: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      const bytes = Buffer.alloc(1024 * 1024, `line ${n.toString()} of the harbour log\n`);
      files.push((await upload(h.t.client, `log-${n.toString()}.txt`, bytes)).uploadId);
    }
    const run = await stall(async () => {
      const { runId } = await h.send(conversationId, 'Read these', files);
      await h.until(() => h.hostRunsOf(runId!).length).toBe(1);
      return runId!;
    });
    say('dispatch', { bytes: 5 * 1024 * 1024, tookMs: run.took, longestStallMs: run.longest });
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { isKodaError, realClock } from '../../kernel';
import { hostRig, type HostRig } from '../registry/testing';
import { runScript } from '../script';
import { UNUSED_MS } from '../ssh';
import { fakeWindows, hasPowerShell } from '../windows/testing';
import { metricsRequest, readMetrics } from './read';
import { createHostMetrics, METRICS_MS, type HostMetricsSampler } from '.';

const AT = '2026-01-01T00:00:00.000Z';
const said = (lines: Record<string, string | string[]>) =>
  Object.entries(lines)
    .flatMap(([name, value]) => [value].flat().map((one) => `koda-is ${name} ${one}\n`))
    .join('');
const linux = (cpu: string) =>
  said({
    cpu,
    load: '0.52 0.58 0.59 1/977 12345',
    memory: ['MemTotal:       16000000 kB', 'MemAvailable:   12000000 kB'],
    disk: '//nas/my disk 200000000 50000000 150000000 25% /home of ada',
  });

describe('the numbers that a host gives', () => {
  it('reads those of Linux, and the load of the processors from two answers', () => {
    const first = readMetrics(linux('cpu  100 0 100 700 100 0 0 0 0 0'), undefined, AT);
    expect(first.metrics).toEqual({
      cpuPct: null,
      memUsedBytes: 4_000_000 * 1_024,
      memTotalBytes: 16_000_000 * 1_024,
      diskFreeBytes: 150_000_000 * 1_024,
      diskTotalBytes: 200_000_000 * 1_024,
      load1: 0.52,
      at: AT,
    });
    // 100 more ticks, of which 25 were work. Waiting for a disk is none.
    const next = linux('cpu  120 0 105 760 115 0 0 0 999 0');
    expect(readMetrics(next, first.cpu, AT).metrics.cpuPct).toBe(25);
    // The host started again, so its counters did too.
    const again = readMetrics(linux('cpu  1 0 1 7 1 0 0 0'), first.cpu, AT);
    expect(again.metrics.cpuPct).toBeNull();
    expect(again.cpu).toEqual({ busy: 2, total: 10 });
  });

  it('reads those of macOS', () => {
    const { metrics } = readMetrics(
      said({
        top: 'CPU usage: 6.25% user, 9.50% sys, 84.25% idle',
        load: '{ 2.10 1.90 1.80 }',
        memsize: '17179869184',
        pages: [
          'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
          'Pages free:                              100000.',
          'Pages wired down:                         50000.',
          'Pages purgeable:                          10000.',
          'Anonymous pages:                         300000.',
          'Pages occupied by compressor:             60000.',
        ],
        disk: '/dev/disk3s5 482797652 300000000 150000000 67% /System/Volumes/Data',
      }),
      undefined,
      AT,
    );
    expect(metrics).toMatchObject({
      cpuPct: 15.8,
      memUsedBytes: 400_000 * 16_384,
      memTotalBytes: 17_179_869_184,
      diskFreeBytes: 150_000_000 * 1_024,
      load1: 2.1,
    });
  });

  it('reads those of Windows, and says null for all that a host leaves out', () => {
    const windows = said({
      cpu: '100 0 100 800',
      memory: ['MemTotal: 8000000 kB', 'MemAvailable: 2000000 kB'],
      drive: '100000000 400000000',
    }).replaceAll('\n', '\r\n');
    expect(readMetrics(windows, { busy: 100, total: 200 }, AT).metrics).toEqual({
      cpuPct: 12.5,
      memUsedBytes: 6_000_000 * 1_024,
      memTotalBytes: 8_000_000 * 1_024,
      diskFreeBytes: 100_000_000,
      diskTotalBytes: 400_000_000,
      load1: null,
      at: AT,
    });
    const nothing = readMetrics('motd\nkoda-is memory MemTotal: 5 kB\n', undefined, AT);
    expect(nothing.metrics).toEqual({
      cpuPct: null,
      memUsedBytes: null,
      memTotalBytes: 5_120,
      diskFreeBytes: null,
      diskTotalBytes: null,
      load1: null,
      at: AT,
    });
  });
});

it.runIf(hasPowerShell)(
  'L24b §5.30: a Windows host says its numbers without the service that only administrators reach',
  { timeout: 60_000 },
  async () => {
    const there = await fakeWindows('powershell');
    try {
      const { command, input } = metricsRequest('windows');
      const use = { timeoutMs: 30_000 };
      const look = () => runScript(there.link.exec, command, input, use, realClock);
      const first = readMetrics((await look()).stdout, undefined, AT);
      const { metrics } = readMetrics((await look()).stdout, first.cpu, AT);
      expect(metrics).toMatchObject({
        cpuPct: 25,
        memTotalBytes: 17_174_360_064,
        memUsedBytes: 17_174_360_064 - 13_309_259_776,
        load1: null,
      });
      expect(there.ran.at(-1)).not.toMatch(/Cim|Wmi/);
    } finally {
      await there.close();
    }
  },
);

describe.skipIf(process.platform !== 'linux')('hosts.metrics', () => {
  let t: MigratedTestDb;
  let rig: HostRig;
  let fake: FakeSsh;
  let id: string;
  let metrics: HostMetricsSampler;
  beforeEach(async () => {
    t = migratedTestDb();
    rig = hostRig(t);
    fake = await startFakeSsh({ users: rig.users });
    id = rig.add('box', { address: fake.host, port: fake.port });
    rig.trust(id, fake);
    metrics = createHostMetrics({ links: rig.links, clock: t.clock, logger: t.logger });
  });
  afterEach(async () => {
    metrics.stop();
    rig.links.stop();
    await fake.close();
    t.close();
  });
  const asked = () => fake.log.commands.length;
  /** Waits until the host answered so many times. */
  const answers = async (count: number) => {
    await expect.poll(() => metrics.count(id)).toBe(count);
  };

  it('measures a host each minute, and each 5 s while somebody looks', async () => {
    const over = new AbortController();
    const early = metrics.watch(id, over.signal).next();
    await expect(early).rejects.toMatchObject({ code: 'host.offline' });
    await rig.links.need(id);
    const before = asked();
    t.clock.advance(0);
    await answers(1);
    expect(metrics.of(id)).toMatchObject({ cpuPct: null, load1: expect.any(Number) });
    expect(metrics.of(id)?.memTotalBytes).toBeGreaterThan(1e8);
    expect(metrics.of(id)?.diskTotalBytes).toBeGreaterThan(1e8);
    t.clock.advance(METRICS_MS.second);
    await answers(2);
    t.clock.advance(METRICS_MS.quiet - 1);
    expect(asked() - before).toBe(2);
    t.clock.advance(1);
    await answers(3);

    const seen: unknown[] = [];
    const reading = (async () => {
      for await (const frame of metrics.watch(id, over.signal)) seen.push(frame);
    })();
    // The last answer at once, and a new one.
    await expect.poll(() => seen.length).toBe(1);
    t.clock.advance(0);
    await answers(4);
    t.clock.advance(METRICS_MS.watched);
    await answers(5);
    await expect.poll(() => seen.length).toBe(3);
    expect(seen.at(-1)).toMatchObject({ type: 'items', cursor: 3, items: [metrics.of(id)] });

    // It waits while the host is away and goes on after that.
    fake.link.cut();
    await expect.poll(() => metrics.of(id)).toBeUndefined();
    fake.link.restore();
    await rig.links.need(id);
    t.clock.advance(0);
    await expect
      .poll(() => seen.filter((f) => (f as { type: string }).type === 'items').length)
      .toBe(4);
    over.abort();
    await reading;
  });

  it('L24b §4.1: keeps no link open that nobody uses', async () => {
    await rig.links.need(id);
    t.clock.advance(0);
    await answers(1);
    for (let minute = 1; minute <= UNUSED_MS / 60_000 && metrics.of(id); minute += 1) {
      const now = metrics.count(id);
      t.clock.advance(60_000);
      if (rig.links.status(id).state === 'online')
        await expect.poll(() => metrics.count(id)).toBeGreaterThan(now);
    }
    expect(rig.links.status(id).state).toBe('idle');
    expect(rig.told('host.disconnected')).toMatchObject([{ reason: 'unused' }]);
    expect(
      isKodaError(
        await metrics
          .watch(id, new AbortController().signal)
          .next()
          .catch((e: unknown) => e),
      ),
    ).toBe(true);
  });
});

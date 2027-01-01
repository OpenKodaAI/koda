import type { ManagedRuntime } from '@koda/contracts/views/hosts';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createEventStore } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { createDomainBus, FakeClock, KodaError } from '../../kernel';
import type { RuntimePin } from '../install';
import { createHostJobs } from '../jobs';
import { DEFAULTS } from '../registry/records';
import { createHostRows } from '../registry/rows';
import { createHostRuntimes } from '.';

/** When Koda brings Node or uv to a host, and when it does not (L24b §5.34). */

const pinOf = (kind: ManagedRuntime, version: string): RuntimePin => ({
  ...{ kind, version, size: 1, sha256: `${kind}-${version}` },
  url: `https://vendor.invalid/${kind}`,
});

async function rig() {
  const t = migratedTestDb();
  onTestFinished(t.close);
  const rows = createHostRows({ ...t, random: (size) => new Uint8Array(size).fill(3) });
  const id = t.ids.next('hst');
  t.db.write((tx) =>
    rows.insert(tx, id, {
      ...{ ...DEFAULTS, name: 'studio', address: 'studio.invalid', username: 'ada' },
    }),
  );
  const now = {
    link: { hostId: id },
    version: '26.15.0',
    fails: undefined as KodaError | undefined,
  };
  const installer = {
    ensureRuntime: vi.fn((_host: unknown, { kind, version }: RuntimePin) =>
      now.fails
        ? Promise.reject(now.fails)
        : Promise.resolve({ reused: false, program: `/home/ada/.koda/runtime/${kind}-${version}` }),
    ),
    claimRuntimes: vi.fn((..._: unknown[]) => Promise.resolve({ removed: [] })),
  };
  const jobs = createHostJobs({ clock: new FakeClock(5), ids: t.ids });
  const runtimes = createHostRuntimes({
    ...{ ...t, rows, installer, jobs },
    ...{ events: createEventStore(t), domainBus: createDomainBus() },
    links: { need: () => Promise.resolve(now.link as never) },
    open: () => Promise.resolve({ target: 'linux-x64' } as never),
    pin: (kind) => (kind === 'uv' && now.version === '' ? undefined : pinOf(kind, now.version)),
    download: () => Promise.reject(new Error('not in this test')),
  });
  const signal = new AbortController().signal;
  return {
    ...{ t, rows, id, now, installer, jobs, runtimes },
    known: () => rows.get(id).managed_runtimes,
    program: (kind: ManagedRuntime = 'node') => runtimes.program(id, kind, signal),
    async allow(kind: ManagedRuntime = 'node') {
      const { value } = await runtimes.services.installRuntime({ id, kind } as never, {} as never);
      await jobs.running(id, kind)?.done;
      return value.jobId;
    },
    /** The next connection with the host. */
    again: () => void (now.link = { hostId: id }),
  };
}

describe('the runtimes of a host', () => {
  it('come only after a yes, which covers the later versions of the same major', async () => {
    const r = await rig();
    expect(await r.program()).toBeUndefined();
    expect(r.installer.ensureRuntime).not.toHaveBeenCalled();
    await r.allow();
    const yes = r.known().node;
    expect(yes).toEqual({ version: '26.15.0', consentedAt: r.t.clock.now() });
    expect(await r.program('uv')).toBeUndefined();

    r.t.clock.advance(1_000);
    r.now.version = '26.16.1';
    expect(await r.program()).toBe('/home/ada/.koda/runtime/node-26.16.1');
    expect(r.known().node).toEqual({ ...yes, version: '26.16.1' });
    r.now.version = '27.0.0';
    expect(await r.program()).toBeUndefined();
    expect(r.known().node?.version).toBe('26.16.1');
  });

  it('that did not come are asked for again on the next connection, or by a person', async () => {
    const r = await rig();
    await r.allow();
    r.now.fails = new KodaError('host.install_failed');
    r.again();
    await expect(r.program()).rejects.toBe(r.now.fails);
    await expect(r.program()).rejects.toBe(r.now.fails);
    expect(r.installer.ensureRuntime).toHaveBeenCalledTimes(2);
    r.again();
    await expect(r.program()).rejects.toBe(r.now.fails);
    expect(r.installer.ensureRuntime).toHaveBeenCalledTimes(3);
    r.now.fails = undefined;
    await r.allow();
    expect(await r.program()).toMatch(/node-26\.15\.0$/);
  });

  it('are named to the host once for each connection, with all that this namespace uses', async () => {
    const r = await rig();
    await r.allow();
    await r.allow('uv');
    const used = () => r.installer.claimRuntimes.mock.calls.map(([, names]) => names);
    const both = [
      { kind: 'node', version: '26.15.0' },
      { kind: 'uv', version: '26.15.0' },
    ];
    expect(used()).toEqual([both.slice(0, 1), both]);
    await r.program();
    await r.program('uv');
    expect(used()).toHaveLength(2);
    r.again();
    await r.program();
    await r.program('uv');
    expect(used()).toEqual([both.slice(0, 1), both, both]);
  });

  it('are not offered where no build runs, and two clicks are one job', async () => {
    const r = await rig();
    const [first, second] = await Promise.all([r.allow(), r.allow()]);
    expect(first).toBe(second);
    r.now.version = '';
    await expect(r.allow('uv')).rejects.toMatchObject({ code: 'host.unsupported_platform' });
  });
});

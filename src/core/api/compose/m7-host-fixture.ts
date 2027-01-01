import type { HostCapabilities } from '@koda/contracts/entities/host-capabilities';
import { expect, onTestFinished, vi } from 'vitest';
import { autonomousHost, type AutonomousHost } from '../../../../test/fixtures/m7-autonomous-host';
import { hostCore } from '../../../../test/fixtures/m7-host-core';
// eslint-disable-next-line boundaries/dependencies -- the host of the test has a database of its own
import { migratedTestDb } from '../../db/testing';
import type { SourceDefinition } from '../../work/intake';
import { POLL } from './m4-fixture';
import type { ChannelDesktop } from './m7-channels-fixture';
import * as hosts from './m7-hosts';
import { eventDesk, type RunRow } from './m7-events-fixture';

/** This computer as it is composed, with the fake autonomous host as the owner of hosts. */

export const HOUR = 3_600_000;

/** The columns of a run that say which side it is from. */
interface HostRunRow extends RunRow {
  origin: string;
  trigger_ref: string | null;
  dup_of_run_id: string | null;
}

export async function hostDesktop<D extends Pick<ChannelDesktop, 't' | 'runs' | 'agent'>>(
  open: () => Promise<D>,
  {
    sources = () => [],
    skew = 0,
  }: { sources?: () => readonly SourceDefinition[]; skew?: number } = {},
) {
  let host: AutonomousHost | undefined;
  const real = hosts.buildHosts;
  // `CoreOverrides.hosts`, given here so that every other fixture keeps its own way to open a Core.
  const spy = vi
    .spyOn(hosts, 'buildHosts')
    .mockImplementation((k) =>
      real(k, { seam: (at) => made().owner.seam(at), bind: (work) => made().owner.bind(work) }),
    );
  onTestFinished(() => void spy.mockRestore());
  /** The computer asks for its hosts before the test has one, and nothing of it is read yet. */
  const made = () => {
    host ??= autonomousHost(core as never, () => d.runs);
    return host;
  };
  const core = {} as Awaited<ReturnType<typeof hostCore>>;
  const d: D = await open();
  const base = migratedTestDb();
  Object.assign(core, await hostCore(base, { sources: sources(), start: d.t.clock.now() + skew }));
  onTestFinished(() => core.close());
  const { t } = d;
  // What this computer knows of the host since its first probe (L24b §5.8).
  const capabilities = {
    platform: 'posix',
    os: 'Linux',
    arch: 'x64',
    shell: '/bin/sh',
    folders: { home: '/home/dev' },
    tmux: false,
    rg: false,
    docker: false,
    watch: 'polling',
    sandbox: { mechanism: null, relay: false },
    forwards: { remoteTcp: true, streamLocal: true },
    display: { kind: null, permissions: null },
    agentClis: [],
    forgeClis: [],
    posix: { supervisor: 'sh' },
    cpus: null,
    memTotalBytes: null,
    probedAt: '2026-01-01T00:00:00.000Z',
  } satisfies HostCapabilities;
  t.db
    .prepare(
      `insert into hosts
         (id, name, kind, mode, address, namespace, capabilities, created_at, updated_at)
         values (?, 'studio', 'ssh', 'remote-core', 'studio.test', '01J0000000000000000000HOST', ?,
           0, 0)`,
    )
    .run(made().id, JSON.stringify(capabilities));
  const desk = eventDesk(t);

  /** A run and a poll take real time, and no hour of the fake clock may go by in them. */
  const busy = () => {
    t.clock.advance(0);
    return [
      ...t.db.prepare("select id from automation_runs where status in ('queued', 'running')").all(),
      ...t.db
        .prepare('select resource from event_polls where next_poll_at <= ?')
        .all(t.clock.now()),
    ];
  };
  const settled = () => expect.poll(busy, POLL).toEqual([]);

  return {
    d,
    t,
    agent: d.agent,
    ...desk,
    runs: (id?: string) => desk.runs(id) as HostRunRow[],
    host: made(),
    /** Both sides live through the same time, each on its own clock. */
    async together(ms: number, step = 10 * 60_000) {
      for (let left = ms; left > 0; left -= step) {
        // Minute by minute: a run has ten minutes, and a busy machine must not use them up.
        for (let rest = Math.min(left, step); rest > 0; rest -= 60_000) {
          await desk.pass(Math.min(rest, 60_000), 60_000);
          if (busy().length > 0) await settled();
        }
        await core.pass(Math.min(left, step));
      }
    },
    async schedule(agentId: string, patch: object = {}, trigger: object = {}) {
      return desk.watch(agentId, {
        name: 'Digest',
        prompt: 'Write the digest',
        trigger: { kind: 'schedule', cron: '0 * * * *', tz: 'UTC', ...trigger } as never,
        ...patch,
      });
    },
    install: async (id: string, more: object = {}) =>
      (
        await t.client.automations.installOnHost({
          id: id as never,
          hostId: made().id as never,
          ...more,
        })
      ).value,
    uninstall: async (id: string) =>
      (await t.client.automations.uninstallFromHost({ id: id as never })).value,
    automation: (id: string) =>
      t.db.prepare('select * from automations where id = ?').get(id) as Record<string, unknown>,
    /** What this computer took for its own: it ran, or it found the one before still busy. */
    firedHere: (id: string) =>
      t.db
        .prepare(
          `select coalesce(occurrence_key, cause) from automation_runs
            where automation_id = ? and origin = 'local' and skip_reason is not 'missed' order by rowid`,
        )
        .pluck()
        .all(id) as string[],
  };
}

export type HostDesktop = Awaited<ReturnType<typeof hostDesktop<ChannelDesktop>>>;

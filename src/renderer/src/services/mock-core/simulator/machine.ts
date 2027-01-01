import type { ProcessRow } from '@koda/contracts/entities/reports';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import { fail, fixtureId, type MockKernel } from '../kernel';

/** The computer of the demo: what a real Core samples (L22 §4.1) and what synchronizes (§5.6). */

const MB = 1_024 ** 2;
/** Named as the Core names them: the Electron type, what Koda started it for, or the executable. */
const PROCESSES: readonly (Omit<ProcessRow, 'bytes'> & { megabytes: number })[] = [
  { pid: 4_811, name: 'Browser', category: 'main', megabytes: 148 },
  { pid: 4_818, name: 'Tab', category: 'renderer', megabytes: 332 },
  { pid: 4_822, name: 'core', category: 'core', megabytes: 221 },
  { pid: 5_104, name: 'runtime', category: 'agents', megabytes: 196 },
  { pid: 5_139, name: 'runtime', category: 'agents', megabytes: 158 },
  { pid: 5_201, name: 'node', category: 'agents', megabytes: 64 },
  { pid: 5_310, name: 'terminal', category: 'terminals', megabytes: 12 },
  { pid: 5_316, name: 'node', category: 'terminals', megabytes: 98 },
];
const CPU = { main: 1, renderer: 4, core: 2, agents: 9, terminals: 1 } as const;
type Category = keyof typeof CPU;
type Job = StatusSnapshotEntity['syncDetail']['jobs'][number] & { startedAt: number };

export const SYNC_RUN_MS = 1_500;
const SYNC_NOW_MS = 30_000;
const MINUTE = 60_000;

/** `?seed=empty` runs on a system without a sampler, and nothing there synchronizes. */
export class MockMachine {
  private readonly jobs: Job[];

  constructor(
    private readonly kernel: MockKernel,
    private readonly demo: boolean,
  ) {
    const ago = (minutes: number) => {
      const at = kernel.startedAt - minutes * MINUTE;
      return { state: 'idle', startedAt: at, lastSuccessAt: new Date(at).toISOString() };
    };
    this.jobs = demo
      ? [
          { kind: 'forge', ...ago(2) },
          { kind: 'forge', ...ago(3) },
          { kind: 'knowledge', ...ago(11) },
          { kind: 'catalogue', ...ago(190) },
        ]
      : [];
  }

  processes(): ProcessRow[] {
    if (!this.demo) return [];
    return PROCESSES.map(({ megabytes, ...row }) => ({ ...row, bytes: megabytes * MB })).sort(
      (a, b) => b.bytes - a.bytes,
    );
  }

  sample(): Pick<StatusSnapshotEntity, 'memoryBytes' | 'cpuPercent' | 'processes' | 'sampledAt'> {
    if (!this.demo)
      return { memoryBytes: null, cpuPercent: null, processes: null, sampledAt: null };
    const rows = this.processes();
    const categories = Object.keys(CPU) as Category[];
    return {
      memoryBytes: rows.reduce((sum, row) => sum + row.bytes, 0),
      cpuPercent: categories.reduce((sum, category) => sum + CPU[category], 0),
      processes: categories.map((category) => {
        const own = rows.filter((row) => row.category === category);
        return {
          category,
          bytes: own.reduce((sum, row) => sum + row.bytes, 0),
          count: own.length,
          cpuPercent: CPU[category],
        };
      }),
      sampledAt: this.kernel.iso(),
    };
  }

  sync(): Pick<StatusSnapshotEntity, 'sync' | 'syncDetail'> {
    const jobs = this.jobs.map(({ kind, state, lastSuccessAt }) => ({
      kind,
      state,
      lastSuccessAt,
    }));
    const times = jobs.map((job) => job.lastSuccessAt);
    return {
      sync:
        jobs.length === 0
          ? 'none'
          : jobs.some((job) => job.state === 'running')
            ? 'syncing'
            : 'synced',
      syncDetail: {
        lastSuccessAt: times.sort((a, b) => (a ?? '').localeCompare(b ?? ''))[0] ?? null,
        failing: jobs.filter((job) => job.state === 'failing').length,
        jobs,
      },
    };
  }

  /** A job that started less than 30 s ago does not start again (L22 §5.6). */
  syncNow(kinds: readonly string[] | undefined): { started: number } {
    const now = this.kernel.now();
    const due = this.jobs.filter(
      (job) => (!kinds || kinds.includes(job.kind)) && now - job.startedAt >= SYNC_NOW_MS,
    );
    for (const job of due) Object.assign(job, { state: 'running', startedAt: now });
    if (due.length === 0) return { started: 0 };
    this.kernel.timers.setTimeout(() => {
      for (const job of due)
        Object.assign(job, { state: 'idle', lastSuccessAt: this.kernel.iso() });
      this.kernel.change('status', null, 'invalidate');
    }, SYNC_RUN_MS);
    return { started: due.length };
  }

  ports(): NonNullable<StatusSnapshotEntity['ports']> {
    if (!this.demo) return [];
    return [
      { port: 3_000, label: 'web', pid: 5_316, hostId: null },
      { port: 5_432, label: 'postgres', pid: null, hostId: null },
      { port: 3_000, label: 'web', pid: null, hostId: fixtureId('hst', 'mac-mini') },
    ];
  }

  openPort(port: number, hostId: string | null): void {
    if (!this.ports().some((row) => row.port === port && row.hostId === hostId))
      fail('status.port_not_listed');
  }
}

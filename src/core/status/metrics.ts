import type { BridgeResult } from '@koda/contracts/host-bridge';
import type { ProcessOwner } from '@koda/contracts/entities/session';
import type { ProcessRow } from '@koda/contracts/entities/reports';
import { PROCESS_CATEGORIES, type StatusSnapshotEntity } from '@koda/contracts/entities/status';
import { KodaError } from '../kernel';
import type { ProcessSample } from '../processes';

/** What one sample of the machine says about Koda (L22 §5.3). No clock and no I/O here. */

type Category = (typeof PROCESS_CATEGORIES)[number];
type ElectronProcess = BridgeResult<'os.appMetrics'>['processes'][number];

export interface Metrics {
  memoryBytes: number;
  cpuPercent: number | null;
  processes: NonNullable<StatusSnapshotEntity['processes']>;
  /** Biggest first. */
  rows: readonly ProcessRow[];
}

/** Processor time by process at one moment. The next sample counts from it. */
export interface Baseline {
  at: number;
  cpuMs: ReadonlyMap<number, number>;
}

export interface MetricsInput {
  at: number;
  corePid: number;
  /** Logical cores of the machine. */
  cores: number;
  /** Null: no Electron around this Core. */
  electron: readonly ElectronProcess[] | null;
  tree: readonly ProcessSample[];
  owners: readonly { pid: number; owner: ProcessOwner }[];
  previous: Baseline | null;
}

const OWNER_CATEGORY: Record<ProcessOwner, Category> = {
  runtime: 'agents',
  mcp: 'agents',
  browser: 'agents',
  tool: 'agents',
  terminal: 'terminals',
  git: 'core',
  embedder: 'core',
  lsp: 'core',
};

interface Member {
  pid: number;
  name: string;
  category: Category;
  bytes: number;
  /** Share of the whole machine. Null: this sample cannot tell. */
  cpu: number | null;
}

/** A process belongs to the nearest process above it that Koda started, else to the Core. */
function ownerOf(input: MetricsInput): (pid: number) => ProcessOwner | null {
  const owners = new Map(input.owners.map(({ pid, owner }) => [pid, owner]));
  const parents = new Map(input.tree.map(({ pid, parentPid }) => [pid, parentPid]));
  return (pid) => {
    const seen = new Set<number>();
    for (
      let at: number | undefined = pid;
      at !== undefined && !seen.has(at);
      at = parents.get(at)
    ) {
      const owner = owners.get(at);
      if (owner) return owner;
      seen.add(at);
    }
    return null;
  };
}

function electronMembers({ electron, corePid }: MetricsInput): Member[] {
  return (electron ?? []).map(({ pid, type, memoryBytes, cpuPercent }) => {
    // One unknown part makes the sum unknown, never smaller.
    if (memoryBytes === null) throw new KodaError('core.internal', { detail: 'no memory' });
    const category = pid === corePid ? 'core' : type === 'Tab' ? 'renderer' : 'main';
    // For Electron the Core is one utility process among others.
    const name = pid === corePid ? 'core' : type;
    return { pid, name, category, bytes: memoryBytes, cpu: cpuPercent };
  });
}

function treeMembers(input: MetricsInput, known: ReadonlySet<number>): Member[] {
  const { at, cores, previous, owners, corePid } = input;
  const started = new Map(owners.map(({ pid, owner }) => [pid, owner]));
  const owner = ownerOf(input);
  const span = previous ? (at - previous.at) * cores : 0;
  return input.tree
    .filter(({ pid }) => !known.has(pid))
    .map(({ pid, name, bytes, cpuMs }) => {
      let cpu: number | null = null;
      if (previous && cpuMs !== null && span > 0) {
        const before = previous.cpuMs.get(pid) ?? 0;
        // Less time than before is another process with the same number.
        cpu = ((cpuMs >= before ? cpuMs - before : cpuMs) / span) * 100;
      }
      const from = owner(pid);
      return {
        pid,
        name: started.get(pid) ?? (pid === corePid ? 'core' : name),
        category: from ? OWNER_CATEGORY[from] : 'core',
        bytes,
        cpu,
      };
    });
}

function sum(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

export function measure(input: MetricsInput): { metrics: Metrics; baseline: Baseline } {
  const electron = electronMembers(input);
  const members = [...electron, ...treeMembers(input, new Set(electron.map(({ pid }) => pid)))];
  const total = sum(members.map(({ cpu }) => cpu));
  // Every part shrinks with the total, so the categories still add up to it.
  const scale = total !== null && total > 100 ? 100 / total : 1;
  const processes = PROCESS_CATEGORIES.flatMap((category) => {
    const own = members.filter((member) => member.category === category);
    if (own.length === 0) return [];
    const cpu = sum(own.map((member) => member.cpu));
    return {
      category,
      bytes: own.reduce((bytes, member) => bytes + member.bytes, 0),
      count: own.length,
      cpuPercent: cpu === null ? null : Math.min(100, cpu * scale),
    };
  });
  return {
    metrics: {
      memoryBytes: processes.reduce((bytes, category) => bytes + category.bytes, 0),
      cpuPercent: total === null ? null : Math.min(100, total),
      processes,
      rows: members
        .map(({ pid, name, category, bytes }) => ({
          pid,
          name: name.slice(0, 200),
          category,
          bytes,
        }))
        .sort((a, b) => b.bytes - a.bytes || a.pid - b.pid),
    },
    baseline: {
      at: input.at,
      cpuMs: new Map(
        input.tree.flatMap(({ pid, cpuMs }) => (cpuMs === null ? [] : [[pid, cpuMs] as const])),
      ),
    },
  };
}

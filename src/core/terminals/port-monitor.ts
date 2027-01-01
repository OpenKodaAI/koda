import * as z from 'zod';
import type { TerminalView } from '@koda/contracts/entities/terminals';
import { KodaError, type DomainEvents, type CancelTimer } from '../kernel';
import type { OwnedListener, Workspace } from '../workspace';
import { onJobs } from './jobs-feed';
import type { TerminalDeps } from './ports';
type Scope = Pick<TerminalView, 'worktreeId'>;
type Group = { scope: Scope; pids: number[] };
type Sample = DomainEvents['ports.changed'];
type Deps = Pick<TerminalDeps, 'db' | 'bus' | 'clock' | 'domainBus' | 'workspace' | 'redactor'> & {
  pty?: TerminalDeps['pty'];
  excluded?: TerminalDeps['excluded'];
};
const port = z.int().positive().max(65535);
const jobs = z.array(z.strictObject({ pid: z.int().positive() }));

function groupRoots(
  active: Map<string, { scope: Scope; pid: number }>,
  background: { pid: number }[],
) {
  const groups = new Map<string, Group>();
  function add(scope: Scope, pid: number) {
    const key = JSON.stringify(scope);
    const group = groups.get(key) ?? { scope, pids: [] };
    group.pids.push(pid);
    groups.set(key, group);
  }
  for (const { scope, pid } of active.values()) add(scope, pid);
  for (const { pid } of background) add({}, pid);
  return groups;
}
async function collect(ws: Workspace, group: Group, d: Deps): Promise<Sample> {
  const labels = new Map<number, OwnedListener>();
  const numbers = await ws.listListeningPorts(group.pids, (listener) =>
    labels.set(listener.port, listener),
  );
  const ports = [...new Set(z.array(port).parse(numbers))]
    .sort((a, b) => a - b)
    .slice(0, 1000)
    .map((number) => {
      const item = labels.get(number);
      const label = item ? d.redactor.redact(item.label).text.slice(0, 256) : String(number);
      return {
        port: number,
        ...(item ? { pid: item.pid } : {}),
        label: label || String(number),
        state: 'listening' as const,
      };
    });
  return { ...group.scope, ports };
}
export function monitorPorts(d: Deps) {
  const active = new Map<string, { scope: Scope; pid: number }>();
  const query = d.db.conn
    .prepare(`select distinct j.pid from shell_jobs j join processes p on p.pid=j.pid and p.step_id=j.step_id
where j.host_id is null and j.status='running' and p.owner='tool' and p.ended_at is null and p.host_id is null`);
  let samples = new Map<string, Sample>(),
    background: { pid: number }[] = [];
  let current: number[] | null = [];
  const subscribers = new Set<() => void>();
  function notify() {
    for (const subscriber of subscribers) subscriber();
  }
  let cancel: CancelTimer | undefined, busy: Promise<void> | undefined;
  let dirty = false,
    closed = false,
    revision = 0;
  function publish(next: Map<string, Sample>, available: boolean) {
    const previous = samples;
    let changed = (current !== null) !== available;
    samples = next;
    current = available
      ? [...new Set([...next.values()].flatMap((s) => s.ports.map((item) => item.port)))].sort(
          (a, b) => a - b,
        )
      : null;
    for (const [key, sample] of previous) {
      if (next.has(key)) continue;
      changed = true;
      d.domainBus.emit('ports.changed', { ...sample, ports: [] });
    }
    for (const [key, sample] of next) {
      if (JSON.stringify(sample) === JSON.stringify(previous.get(key))) continue;
      changed = true;
      d.domainBus.emit('ports.changed', sample);
    }
    if (changed) notify();
  }
  let retiring: Promise<boolean> | undefined;
  function retireSampler() {
    return (retiring ??= d
      .workspace()
      .closePortSampler?.()
      .then(
        () => true,
        () => false,
      ));
  }
  async function excludeLocal(next: Map<string, Sample>) {
    if (!d.excluded || ![...next.values()].some((s) => s.ports.length)) return true;
    try {
      const own = new Set(await d.excluded());
      for (const sample of next.values())
        sample.ports = sample.ports.filter((p) => !own.has(p.port));
      return true;
    } catch {
      next.clear();
      return false;
    }
  }
  async function read() {
    const version = revision;
    const groups = groupRoots(active, background);
    const next = new Map<string, Sample>();
    let available = true;
    for (const [key, group] of groups) {
      try {
        next.set(key, await collect(d.workspace(), group, d));
      } catch {
        available = false;
      }
      if (closed || revision !== version) return;
    }
    if (!groups.size) available = (await retireSampler()) ?? true;
    else if (!(await excludeLocal(next))) available = false;
    if (!closed && version === revision) publish(next, available);
  }
  function request(changed = false) {
    if (closed) return;
    if (changed) revision++;
    cancel?.();
    if (busy) {
      dirty = true;
      // A silent helper cannot finish its read until its pipes close.
      if (changed && !active.size && !background.length) void retireSampler();
      return;
    }
    busy = read().finally(async () => {
      if (retiring) await retiring;
      retiring = undefined;
      busy = undefined;
      if (closed) return;
      if (dirty) {
        dirty = false;
        request();
        return;
      }
      if (!active.size && !background.length) return;
      const delay =
        d.pty?.visible?.() === false ? 15000 : d.workspace().platform === 'linux' ? 3000 : 10000;
      cancel = d.clock.setTimer(delay, () => request());
    });
  }
  const starting = d.db.conn.prepare(
    "select 1 from shell_jobs where status='running' and host_id is null and pid is null limit 1",
  );
  let retry: CancelTimer | undefined;
  function refreshJobs() {
    // The job's start event precedes assignment of its PID.
    if (!retry && starting.get())
      retry = d.clock.setTimer(500, () => {
        retry = undefined;
        refreshJobs();
      });
    const values = jobs.parse(query.all());
    if (JSON.stringify(background) === JSON.stringify(values)) return;
    background = values;
    request(true);
  }
  const off = onJobs(d, refreshJobs);
  refreshJobs();
  return {
    add(id: string, pid: number, { worktreeId }: Scope) {
      const scope = worktreeId ? { worktreeId } : {};
      const owner = { scope, pid };
      active.set(id, owner);
      request(true);
      let tail = '',
        last = -Infinity;
      return {
        hint(data: string) {
          if (active.get(id) !== owner) return;
          const text = tail + data;
          tail = text.slice(-32);
          if (/https?:\/\/localhost:\d+/i.test(text) && d.clock.now() - last >= 500) {
            last = d.clock.now();
            request();
          }
        },
        remove() {
          if (active.get(id) !== owner) return;
          active.delete(id);
          request(true);
        },
      };
    },
    ports: () => current,
    /** The shells on this machine. They are not children of the Core. */
    pids: () => [...active.values()].map((o) => o.pid),
    listeners: () => (current === null ? null : [...samples.values()]),
    activityChanged: notify,
    onPortsChanged(fn: () => void) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    async close() {
      closed = true;
      subscribers.clear();
      off();
      retry?.();
      cancel?.();
      const [released] = await Promise.all([retireSampler(), busy]);
      if (released === false) throw new KodaError('tool.unavailable');
    },
  };
}

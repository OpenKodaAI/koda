import * as z from 'zod';
import type { TerminalView } from '@koda/contracts/entities/terminals';
import { idSchema } from '@koda/contracts/schemas/id-schema';
import type { CancelTimer, DomainEvents } from '../kernel';
import type { OwnedListener } from '../workspace';
import { onJobs } from './jobs-feed';
import type { TerminalDeps } from './ports';
import { currentLink, tmuxPanes } from './tmux';

/**
 * What terminals and shell jobs listen on, on each host (L24b §5.9). Every host has its own pace,
 * so that a slow one holds up no other and not this computer. Nothing connects a host for this.
 */

type Sample = DomainEvents['ports.changed'];
type Scope = Omit<Sample, 'ports'>;
interface Watched {
  terminals: Map<string, { pid: number; tmux: boolean; scope: Scope }>;
  samples: Map<string, Sample>;
  /** The jobs of agents, whether or not their number is known yet. */
  jobs: boolean;
  next: CancelTimer | undefined;
  busy: Promise<void> | undefined;
  /** Something changed while a look was under way. */
  again: boolean;
}

const POLL_MS = 5_000;
const HINT_MS = 500;
const Port = z.int().positive().max(65_535);
const Pids = z.array(z.int().positive());

const HostId = idSchema('hst');

export function monitorHostPorts(
  d: Pick<TerminalDeps, 'db' | 'bus' | 'clock' | 'domainBus' | 'workspace' | 'redactor' | 'hosts'>,
  changed: () => void,
) {
  const hosts = new Map<string, Watched>();
  let closed = false;
  const atWork = d.db.conn
    .prepare(
      "select distinct host_id from shell_jobs where status='running' and host_id is not null",
    )
    .pluck();
  const jobsOf = d.db.conn
    .prepare(
      `select distinct j.pid from shell_jobs j join processes p on p.pid=j.pid and p.step_id=j.step_id
where j.host_id=? and j.status='running' and p.owner='tool' and p.ended_at is null and p.host_id=j.host_id`,
    )
    .pluck();

  function entry(hostId: string): Watched {
    let found = hosts.get(hostId);
    if (!found) {
      const none = { next: undefined, busy: undefined, again: false, jobs: false };
      found = { terminals: new Map(), samples: new Map(), ...none };
      hosts.set(hostId, found);
    }
    return found;
  }

  async function sample(hostId: string, watched: Watched): Promise<Map<string, Sample>> {
    const next = new Map<string, Sample>();
    const link = currentLink(d, hostId);
    if (!link) return next;
    const ws = d.workspace(hostId);
    // The program of a tab in tmux belongs to the server of tmux, not to the client on the PTY.
    const tabs = [...watched.terminals.values()];
    const panes = tabs.some(({ tmux }) => tmux) ? await tmuxPanes(d, link, ws) : null;
    const whole: Scope = { hostId: HostId.parse(hostId) };
    const roots = new Map<number, Scope>();
    for (const pid of Pids.parse(jobsOf.all(hostId))) roots.set(pid, whole);
    for (const [id, { pid, scope }] of watched.terminals)
      for (const root of panes?.get(id) ?? [pid]) roots.set(root, scope);
    if (!roots.size) return next;
    const found: OwnedListener[] = [];
    await ws.listListeningPorts([...roots.keys()], (listener) => found.push(listener));
    const groups = new Map<string, { scope: Scope; ports: Map<number, OwnedListener> }>();
    for (const listener of found) {
      if (!Port.safeParse(listener.port).success) continue;
      const scope = roots.get(listener.binding?.rootPid ?? listener.pid) ?? whole;
      const key = scope.worktreeId ?? '';
      const group = groups.get(key) ?? { scope, ports: new Map<number, OwnedListener>() };
      if (!group.ports.has(listener.port)) group.ports.set(listener.port, listener);
      groups.set(key, group);
    }
    for (const [key, { scope, ports }] of groups)
      next.set(key, {
        ...scope,
        ports: [...ports.values()]
          .sort((a, b) => a.port - b.port)
          .slice(0, 1_000)
          .map(({ port, pid, label }) => ({
            port,
            ...(pid ? { pid } : {}),
            label: d.redactor.redact(label).text.slice(0, 256) || String(port),
            state: 'listening' as const,
          })),
      });
    return next;
  }

  function publish(watched: Watched, next: Map<string, Sample>) {
    const before = watched.samples;
    watched.samples = next;
    let differs = false;
    for (const [key, old] of before) {
      if (next.has(key)) continue;
      differs = true;
      d.domainBus.emit('ports.changed', { ...old, ports: [] });
    }
    for (const [key, now] of next) {
      if (JSON.stringify(now) === JSON.stringify(before.get(key))) continue;
      differs = true;
      d.domainBus.emit('ports.changed', now);
    }
    if (differs) changed();
  }

  function look(hostId: string) {
    const watched = hosts.get(hostId);
    if (closed || !watched) return;
    watched.next?.();
    watched.next = undefined;
    if (watched.busy) {
      watched.again = true;
      return;
    }
    watched.busy = sample(hostId, watched)
      // The host is away or does not answer. What listened there is not known any more.
      .catch(() => new Map<string, Sample>())
      .then((next) => {
        watched.busy = undefined;
        if (closed) return;
        publish(watched, next);
        if (!watched.terminals.size && !watched.jobs) {
          hosts.delete(hostId);
          publish(watched, new Map());
          return;
        }
        const wait = watched.again ? 0 : POLL_MS;
        watched.again = false;
        watched.next = d.clock.setTimer(wait, () => {
          look(hostId);
        });
      });
  }

  function jobsChanged() {
    const now = new Set(z.array(z.string()).parse(atWork.all()));
    for (const id of now) entry(id);
    for (const [id, watched] of hosts) {
      const jobs = now.has(id);
      // A second job, or the end of one of two, is seen by the next look.
      if (watched.jobs === jobs) continue;
      watched.jobs = jobs;
      look(id);
    }
  }
  const off = onJobs(d, jobsChanged);
  jobsChanged();

  return {
    /** `tmux`: the program of the tab belongs to the server of tmux on that host. */
    add(
      id: string,
      pid: number,
      { worktreeId, hostId }: Pick<TerminalView, 'worktreeId' | 'hostId'>,
      tmux: boolean,
    ) {
      if (!hostId) throw new TypeError('A terminal of this computer');
      const watched = entry(hostId);
      const owner = { pid, tmux, scope: { hostId, ...(worktreeId ? { worktreeId } : {}) } };
      watched.terminals.set(id, owner);
      look(hostId);
      let tail = '';
      let last = -Infinity;
      return {
        hint(data: string) {
          if (watched.terminals.get(id) !== owner) return;
          const text = tail + data;
          tail = text.slice(-32);
          if (!/https?:\/\/localhost:\d+/i.test(text) || d.clock.now() - last < HINT_MS) return;
          last = d.clock.now();
          look(hostId);
        },
        remove() {
          if (watched.terminals.get(id) !== owner) return;
          watched.terminals.delete(id);
          look(hostId);
        },
      };
    },
    listeners: (): readonly Sample[] =>
      [...hosts.values()].flatMap((one) => [...one.samples.values()]),
    /** A look that is under way ends with its connection, and tells nobody. */
    close() {
      closed = true;
      off();
      for (const watched of hosts.values()) watched.next?.();
    },
  };
}

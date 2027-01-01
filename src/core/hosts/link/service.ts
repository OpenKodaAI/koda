import { inBackground } from '../../kernel';
import type { CoreLinkDeps, CoreEntry, CoreRun } from './core-link';
import { runCoreLink } from './core-link';
import { lastCoreLink } from './last';
import type { CoreLinks, CoreLinkStatus, NewDataDirectory } from './ports';
import type { HostConnections, HostLink } from '../ports';
import { createReconnectSteps } from './steps';

/** The links with the Cores of all hosts. Each lives inside the SSH connection of its host. */
export interface CoreLinkService extends CoreLinks {
  /** A person wants it now: the way out of `core_down`, and of a frozen link after an update. */
  retry(hostId: string): void;
  /** Another network, or awake again. */
  nudge(): void;
  /** The mode, the namespace or the version there changed: this link ends, and another one begins. */
  renew(hostId: string): void;
  /**
   * Koda leaves the host, which has no Core for anybody else from now on: this reads the last of
   * it (L24b §5.23). It throws when a later connection has to do it.
   */
  last(ssh: HostLink, signal: AbortSignal): Promise<void>;
  start(): void;
  stop(): void;
}

const ABSENT: CoreLinkStatus = { state: 'absent', error: null };

export function createCoreLinks(
  deps: Omit<CoreLinkDeps, 'steps' | 'hello'> & {
    links: Pick<HostConnections, 'current' | 'onStatus'>;
    hello(
      session: Parameters<CoreLinkDeps['hello']>[0],
      renewed: readonly NewDataDirectory[],
    ): ReturnType<CoreLinkDeps['hello']>;
  },
): CoreLinkService {
  const { links } = deps;
  const steps = createReconnectSteps();
  const renewed: NewDataDirectory[] = [];
  const entries = new Map<string, CoreEntry>();
  const runs = new Map<string, CoreRun>();
  const listeners = new Set<Parameters<CoreLinks['onStatus']>[0]>();
  const greeted = {
    ...deps,
    hello: (session: Parameters<CoreLinkDeps['hello']>[0]) => deps.hello(session, renewed),
  };
  let off = () => {};
  let started = false;

  const entryOf = (hostId: string): CoreEntry => {
    const known = entries.get(hostId);
    if (known) return known;
    const made = { hostId, status: ABSENT, session: undefined, starts: [], attempts: 0 };
    entries.set(hostId, made);
    return made;
  };
  function set(entry: CoreEntry, status: CoreLinkStatus): void {
    const before = entry.status;
    entry.status = status;
    for (const listener of listeners)
      inBackground(deps.logger, 'the state of a host', () =>
        listener(entry.hostId, status, before),
      );
  }
  function begin(hostId: string): void {
    const ssh = links.current(hostId);
    if (!started || !ssh || runs.has(hostId) || !deps.hasCore(hostId)) return;
    const run = runCoreLink(
      { ...greeted, steps: (session, hello) => steps.run(session, hello) },
      entryOf(hostId),
      ssh,
      set,
    );
    runs.set(hostId, run);
    inBackground(deps.logger, 'the link with the Core of a host', () =>
      run.done.finally(() => {
        runs.delete(hostId);
        // The next connection may have come before this one was over.
        begin(hostId);
      }),
    );
  }
  const sessionIn = (hostId: string, state: CoreLinkStatus['state']) => {
    const entry = entries.get(hostId);
    return entry?.status.state === state ? entry.session : undefined;
  };

  return {
    status: (hostId) => entries.get(hostId)?.status ?? ABSENT,
    current: (hostId) => sessionIn(hostId, 'linked'),
    frozen: (hostId) => sessionIn(hostId, 'frozen'),
    onStatus(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    step: (step) => steps.add(step),
    parting: (work) => steps.parting(work),
    onNewDataDirectory: (listener) => void renewed.push(listener),
    retry(hostId) {
      const entry = entries.get(hostId);
      if (entry?.status.state === 'linked') return;
      if (entry) entry.starts.length = 0;
      entry?.session?.drop();
      runs.get(hostId)?.nudge(true);
      begin(hostId);
    },
    nudge() {
      for (const run of runs.values()) run.nudge(false);
    },
    renew(hostId) {
      const entry = entries.get(hostId);
      if (entry) entry.starts.length = 0;
      entry?.session?.drop();
      runs.get(hostId)?.nudge(true);
      begin(hostId);
    },
    async last(ssh, signal) {
      const { hostId } = ssh;
      const entry = entryOf(hostId);
      const run = runs.get(hostId);
      if (run) {
        // It ends by itself, because nobody wants this Core any more.
        entry.session?.drop();
        run.nudge(true);
        await run.done;
      }
      await lastCoreLink({ ...greeted, work: steps.last }, entry, ssh, signal, set);
    },
    start() {
      started = true;
      off = links.onStatus((hostId, now, before) => {
        if (now.state === 'online' && before.state !== 'online') begin(hostId);
      });
    },
    stop() {
      started = false;
      off();
      for (const entry of entries.values()) entry.session?.drop();
    },
  };
}

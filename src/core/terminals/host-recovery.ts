import type { TerminalView } from '@koda/contracts/entities/terminals';
import type { TerminalDeps } from './ports';
import type { terminalRows } from './rows';
import type { runPty } from './lifetime';
import { closeSession, currentLink, type HostLink } from './tmux';

export type PendingLaunch = {
  controller: AbortController;
  started: Promise<void>;
  link: HostLink | undefined;
};
type Operations = {
  running: ReadonlyMap<string, ReturnType<typeof runPty>>;
  ending: ReadonlyMap<string, Promise<number>>;
  pending: ReadonlyMap<string, PendingLaunch>;
};
export function hostRecovery(
  d: TerminalDeps,
  rows: ReturnType<typeof terminalRows>,
  { running, ending, pending }: Operations,
  attach: (row: TerminalView, link: HostLink) => Promise<void>,
) {
  let closed = false;
  const jobs = new Map<string, { signal: AbortSignal; done: Promise<void> }>();
  function active(link: HostLink) {
    return !closed && currentLink(d, link.hostId)?.signal === link.signal;
  }
  async function resume(id: string, link: HostLink) {
    const previous = running.get(id);
    if (previous?.input.aborted) await previous.exited;
    const row = rows.current(id);
    if (row?.state === 'lost' && rows.hosts.owns(row) && active(link)) await attach(row, link);
  }
  async function recover(link: HostLink) {
    if (!link.tmux || !active(link)) return;
    const tabs = rows.list().filter((row) => row.hostId === link.hostId);
    // An offline close writes its cleanup marker only after the last checkpoint drains.
    await Promise.allSettled(tabs.map(({ id }) => ending.get(id)));
    for (const id of rows.hosts.outstanding(link.hostId)) {
      if (!active(link)) return;
      if (await closeSession(d, link.hostId, id)) rows.hosts.completed(link.hostId, id);
    }
    for (const { id } of tabs) {
      if (!active(link)) return;
      await resume(id, link);
    }
  }
  function retirePrevious(link: HostLink) {
    const replaced = (old: HostLink | undefined) =>
      old?.hostId === link.hostId && old.signal !== link.signal;
    for (const client of running.values()) if (replaced(client.link)) client.disconnect();
    for (const launch of pending.values()) if (replaced(launch.link)) launch.controller.abort();
  }
  async function connected(hostId: string) {
    const link = currentLink(d, hostId);
    if (closed || !link) return;
    retirePrevious(link);
    const previous = jobs.get(hostId);
    if (previous?.signal === link.signal) return previous.done;
    const done = (previous ? previous.done : Promise.resolve()).then(() => recover(link));
    jobs.set(hostId, { signal: link.signal, done });
    try {
      await done;
    } finally {
      if (jobs.get(hostId)?.done === done) jobs.delete(hostId);
    }
  }
  const unsubscribe = d.hosts?.onConnected(connected);
  return async () => {
    closed = true;
    unsubscribe?.();
    await Promise.all([...jobs.values()].map((job) => job.done));
  };
}

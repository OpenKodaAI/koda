import { FORWARD_LOOPBACK } from '@koda/contracts/entities/hosts';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { TerminalSessions } from '../../terminals';

const limit = 50;
const maxLabel = 80;
type Port = NonNullable<StatusSnapshotEntity['ports']>[number];

export interface PortsOfHosts {
  nameOf(hostId: string): string | undefined;
  /** What a person opened on this computer (L24b §5.9). */
  forwards(): readonly {
    hostId: string;
    remoteHost: string;
    remotePort: number;
    localUrl: string;
    label?: string | undefined;
    state: 'open' | 'closed' | 'error';
  }[];
}
const LOOPBACK: readonly string[] = FORWARD_LOOPBACK;

/** The ports of this computer and of its hosts, in one list (L20 §5.14, L22 §5.4). */
export function terminalStatus(
  sessions: Pick<TerminalSessions, 'listeners' | 'onPortsChanged' | 'activeCount'> &
    Partial<Pick<TerminalSessions, 'hostListeners'>>,
  nameOf: (id: string) => string | undefined,
  hosts?: PortsOfHosts,
) {
  function remote(): Port[] {
    if (!hosts) return [];
    const visible = new Map<string, Port>();
    const name = (hostId: string) => hosts.nameOf(hostId) ?? hostId;
    for (const { hostId, worktreeId, ports } of sessions.hostListeners?.() ?? []) {
      if (!hostId) continue;
      const tree = worktreeId && nameOf(worktreeId);
      for (const { port, pid, label } of ports) {
        const key = `${hostId}:${port.toString()}`;
        if (visible.has(key)) continue;
        const parts = [name(hostId), label, ...(tree ? [tree] : [])];
        visible.set(key, { port, label: cut(parts), pid: pid ?? null, hostId });
      }
    }
    for (const forward of hosts.forwards()) {
      const { hostId, remoteHost, remotePort: port, localUrl, state } = forward;
      // A port of another machine behind the host stays on the page of the host.
      if (state !== 'open' || !LOOPBACK.includes(remoteHost)) continue;
      const key = `${hostId}:${port.toString()}`;
      const label = cut([name(hostId), ...(forward.label ? [forward.label] : [])]);
      visible.set(key, { ...(visible.get(key) ?? { port, label, pid: null, hostId }), localUrl });
    }
    return [...visible.values()];
  }
  const cut = (parts: readonly string[]) => parts.join(' · ').slice(0, maxLabel);

  return {
    activeCount: sessions.activeCount,
    onPortsChanged: sessions.onPortsChanged,
    ports() {
      const samples = sessions.listeners();
      const there = remote();
      // Unknown here is no reason to hide what a host says.
      if (samples === null && there.length === 0) return null;
      const visible = new Map<number, Port>();
      for (const sample of samples ?? []) {
        if (sample.hostId) continue;
        const tree = sample.worktreeId && nameOf(sample.worktreeId);
        for (const item of sample.ports) {
          if (item.state !== 'listening' || visible.has(item.port)) continue;
          visible.set(item.port, {
            port: item.port,
            label: cut([item.label, ...(tree ? [tree] : [])]),
            pid: item.pid ?? null,
            hostId: null,
          });
        }
      }
      return [...visible.values(), ...there]
        .sort((a, b) => a.port - b.port || (a.hostId ?? '').localeCompare(b.hostId ?? ''))
        .slice(0, limit);
    },
  };
}

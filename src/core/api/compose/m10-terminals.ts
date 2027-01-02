import { KodaError } from '../../kernel';
import type { WorkingCopy } from '../../code';
import type { HostLink } from '../../hosts';
import type {
  SignInForward,
  SignInForwardRequest,
  TerminalDeps,
  TerminalHosts,
  TerminalProjects,
} from '../../terminals';
import type { HostRunsService } from './m10-host-runs';
import { keepHosts } from './m10-host-keep';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/** Terminals of SSH hosts (L24b §5.7, L20 §5.13). */

const tree = `select t.repo_id as repoId, t.id as worktreeId, t.path as root, r.path as mainRoot,
    r.host_id as hostId, r.object_format as format, r.git
  from worktrees t join repos r on r.id = t.repo_id where r.host_id is not null and t.state = 'ready'`;
const OPEN = `('starting', 'running', 'lost', 'reattaching')`;

export function hostTerminals(
  k: Kernel,
  hosts: Pick<HostLinks, 'links' | 'rows' | 'forwards'>,
  runs: Pick<HostRunsService, 'workspaceOf' | 'meet'>,
) {
  const { links, rows } = hosts;
  const logger = k.logger.child({ module: 'terminals' });
  const open = k.db.conn
    .prepare(
      `select distinct host_id from terminals where host_id is not null and state in ${OPEN}`,
    )
    .pluck();
  const keep = keepHosts(k, hosts, () => open.all() as string[]);

  const signals = new WeakMap<HostLink, AbortSignal>();
  /** One signal for each connection, which ends with it. */
  function signalOf(link: HostLink): AbortSignal {
    let signal = signals.get(link);
    if (!signal) {
      const lost = new AbortController();
      void link.lost.then(() => {
        lost.abort();
      });
      signal = lost.signal;
      signals.set(link, signal);
    }
    return signal;
  }

  const terminals: TerminalHosts = {
    async ready(hostId, signal) {
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      await runs.meet(hostId);
    },
    connection(hostId) {
      const link = links.current(hostId);
      const has = rows.find(hostId)?.capabilities;
      if (!link || !has) return undefined;
      // A Windows host has no login shell. It says which PowerShell answered, and that is no path.
      const shell = has.platform === 'windows' ? {} : { shell: has.shell };
      return { tmux: has.tmux, signal: signalOf(link), ...shell };
    },
    onConnected: (recover) =>
      links.onStatus((hostId, now, before) => {
        if (now.state !== 'online' || before.state === 'online') return;
        recover(hostId).catch((error: unknown) => {
          logger.warn('terminals of a host did not come back', { hostId, error });
        });
      }),
  };

  type Row = Omit<WorkingCopy, 'git'> & { git: number };
  const byId = k.db.conn.prepare<[string], Row>(`${tree} and t.id = ?`);
  const main = k.db.conn.prepare<[string], Row>(`${tree} and t.is_primary = 1 and r.id = ?`);
  const copyOf = (row: Row | undefined) => row && { ...row, git: row.git === 1 };

  return {
    hosts: terminals,
    /** The checkouts of hosts. Their git waits for a later package of M10 (L20 §5.13). */
    projects: (local: TerminalProjects): TerminalProjects => ({
      resolve: (id) => copyOf(byId.get(id)) ?? local.resolve(id),
      primary: (id) => copyOf(main.get(id)) ?? local.primary(id),
      ...(local.scriptTarget ? { scriptTarget: local.scriptTarget } : {}),
    }),
    workspace: (hostId: string, by: Parameters<TerminalDeps['workspace']>[1]) =>
      runs.workspaceOf(hostId, {
        // A terminal belongs to a person. It opens no file through Koda.
        guard: () => 'outside_scope',
        principal: by ?? null,
        ...(by === undefined ? { bare: true } : {}),
      }),
    /** A port of a sign-in on a host, under the same number here (L20 §5.13.5). */
    async signInForward(request: SignInForwardRequest): Promise<SignInForward> {
      const { hostId, port, address, signal, connection } = request;
      try {
        const loan = await hosts.forwards.lend({
          hostId,
          remotePort: port,
          remoteHost: address,
          exact: true,
          owner: 'sign-in',
          signal: AbortSignal.any([signal, connection]),
        });
        const { localPort, close } = loan;
        return { request, bound: true, localAddress: '127.0.0.1', localPort, close };
      } catch (error) {
        if (error instanceof KodaError && error.code === 'host.local_port_unavailable')
          throw new KodaError('runtime.sign_in_port_busy', { params: { port }, cause: error });
        throw error;
      }
    },
    /** The tabs that the last Core left want their hosts back. Each host is asked once. */
    start(): void {
      keep.look();
      for (const id of keep.held())
        // The host says what is wrong, and its tabs stay as they are.
        runs.meet(id).catch(() => undefined);
    },
    stop: keep.stop,
  };
}
export type HostTerminals = ReturnType<typeof hostTerminals>;

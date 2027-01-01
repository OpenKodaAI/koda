import type { ComputerActor } from '../../computer';
import type { GuardrailsPolicy } from '../../guardrails';
import type { PrivateReach } from '../../egress-proxy';
import type { TerminalSessions } from '../../terminals';
import type { HostPages } from './m10-host-pages';
import type { Kernel } from './types';

/** The checkout of a run whose owner works in it (L20). */
export interface Checkout {
  worktreeId: string;
  repoId: string | null;
  remoteHosts: readonly string[];
}

const covers = (pattern: string, host: string) =>
  pattern === host || (pattern.startsWith('*.') && host.endsWith(pattern.slice(1)));
export const isLoopback = (address: string) =>
  address === '::1' || /^127(?:\.\d{1,3}){3}$/.test(address);

/**
 * Whether a run may open an address of this computer or of the local network (L23 §5.1): a port that
 * its own worktree serves, or a host that the person allowed (R4525).
 */
export function localReach(
  k: Pick<Kernel, 'db'>,
  deps: {
    policy: Pick<GuardrailsPolicy, 'egress' | 'rules'>;
    checkout(runId: string): Checkout | undefined;
    terminals: Pick<TerminalSessions, 'listeners'>;
    hosts: HostPages;
  },
) {
  const entries = k.db.conn
    .prepare<[string, string], string>(
      `select host from egress_hosts where source = 'user' and (scope = 'global'
        or (scope = 'agent' and scope_id = ?) or (scope = 'repo' and scope_id = ?))`,
    )
    .pluck();

  return (
    actor: ComputerActor,
    target: { host: string; address: string; port: number },
    ended: AbortSignal,
  ): PrivateReach | Promise<PrivateReach> => {
    const checkout = deps.checkout(actor.runId);
    // `localhost` is the host of the run then, and never this computer (L23 §5.11).
    if (actor.hostId !== null)
      return deps.hosts.reach(actor.hostId, checkout?.worktreeId, target, ended);
    if (checkout && isLoopback(target.address)) {
      const served = deps.terminals
        .listeners()
        ?.some(
          (sample) =>
            !sample.hostId &&
            sample.worktreeId === checkout.worktreeId &&
            sample.ports.some(({ port, state }) => port === target.port && state === 'listening'),
        );
      if (served) return true;
    }
    const host = target.host.toLowerCase().replace(/\.$/, '');
    const rules = deps.policy.rules.compiled(actor.agentId);
    const repoId = checkout?.repoId ?? null;
    const byPerson =
      entries.all(actor.agentId, repoId ?? '').some((entry) => covers(entry, host)) ||
      rules.some(
        ({ effect, matcher }) =>
          effect === 'allow' && matcher.kind === 'host' && covers(matcher.host, host),
      );
    if (!byPerson) return false;
    const query = {
      agentId: actor.agentId,
      repoId,
      remoteHosts: checkout?.remoteHosts ?? [],
      restricted: actor.unattended,
      rules,
    };
    // This reads the signature of each row and gives an `ask` rule the last word.
    return deps.policy.egress.hostClass(query, host) !== null;
  };
}

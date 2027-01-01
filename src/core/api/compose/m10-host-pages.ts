import type { LentPort } from '../../egress-proxy';
import type { HostForwards } from '../../hosts';
import type { TerminalSessions } from '../../terminals';
import { isLoopback } from './m9-browser-access';

/** The pages of an SSH host in the browser of this computer (L23 §5.11). */

export interface HostPages {
  /**
   * The port here that leads to a port of the host, or false. Only a port that the host was seen to
   * listen on is lent, and the loan ends with the last run that asked for it.
   */
  reach(
    hostId: string,
    worktreeId: string | undefined,
    target: { address: string; port: number },
    ended: AbortSignal,
  ): Promise<LentPort | false>;
}

interface Loan {
  lent: Promise<LentPort | false>;
  users: Set<AbortSignal>;
  end: AbortController;
}

export function hostPages(deps: {
  forwards: Pick<HostForwards, 'lend' | 'all'>;
  listeners: TerminalSessions['hostListeners'];
  ownPorts(): readonly number[] | Promise<readonly number[]>;
}): HostPages {
  const loans = new Map<string, Loan>();

  async function lend(
    hostId: string,
    remotePort: number,
    end: AbortController,
  ): Promise<LentPort | false> {
    // The listeners of the forwards are in this process too. They are ports of a host.
    const forwarded = new Set(deps.forwards.all().map(({ localPort }) => localPort));
    const own = new Set((await deps.ownPorts()).filter((port) => !forwarded.has(port)));
    if (own.has(remotePort)) return false;
    const loan = await deps.forwards
      .lend({ hostId, remotePort, owner: 'work', signal: end.signal })
      .catch(() => null);
    if (!loan) return false;
    const { localPort: port } = loan;
    // The loan has 127.0.0.1 for itself while it lives. A port of Koda at another address of this
    // computer may still have the same number.
    if (own.has(port)) {
      loan.close();
      return false;
    }
    return {
      port,
      live: () =>
        !end.signal.aborted &&
        deps.forwards
          .all()
          .some(
            (one) =>
              one.owner === 'work' &&
              one.hostId === hostId &&
              one.remotePort === remotePort &&
              one.localPort === port,
          ),
    };
  }

  function take(hostId: string, port: number): Loan {
    const key = `${hostId}:${port}`;
    const known = loans.get(key);
    if (known) return known;
    const end = new AbortController();
    const loan: Loan = { lent: lend(hostId, port, end), users: new Set(), end };
    loans.set(key, loan);
    const forget = () => {
      if (loans.get(key) === loan) loans.delete(key);
    };
    end.signal.addEventListener('abort', forget, { once: true });
    void loan.lent.then((lent) => {
      if (!lent) end.abort();
    });
    return loan;
  }

  function use(loan: Loan, ended: AbortSignal): void {
    if (loan.users.has(ended)) return;
    loan.users.add(ended);
    const leave = () => {
      loan.users.delete(ended);
      if (loan.users.size === 0) loan.end.abort();
    };
    ended.addEventListener('abort', leave, { once: true });
  }

  return {
    async reach(hostId, worktreeId, target, ended) {
      const detected = deps.listeners().some(
        (sample) =>
          sample.hostId === hostId &&
          // The commands of agents and the plain terminals of the host have no checkout.
          (sample.worktreeId === undefined || sample.worktreeId === worktreeId) &&
          sample.ports.some(({ port, state }) => port === target.port && state === 'listening'),
      );
      if (!detected || !isLoopback(target.address) || ended.aborted) return false;
      for (let tries = 0; tries < 2; tries += 1) {
        const loan = take(hostId, target.port);
        use(loan, ended);
        const lent = await loan.lent;
        if (!lent || ended.aborted) return false;
        if (lent.live()) return lent;
        // The host was away since then. The next loan can have another number.
        loan.end.abort();
      }
      return false;
    },
  };
}

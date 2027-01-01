import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import { KodaError } from '../../kernel';
import { narrower } from './narrow';
import type { AutonomyDeps, SetAutonomy } from './ports';
import type { Clock } from '../../kernel';
import type { AutonomyState } from './state';

type Input = Parameters<SetAutonomy>[0];

/**
 * `hostlink.autonomy.set` (L24b §3.2, §5.33). It is the first word of a desktop about what may run
 * here alone, so the policy is stored before anything is started or installed.
 */
export function createSet(
  deps: Pick<AutonomyDeps, 'vault' | 'killSwitch' | 'wake' | 'moreToSpend'>,
  { state, clocks, clock }: { state: AutonomyState; clocks: { look(): void }; clock: Clock },
): SetAutonomy {
  const { vault, killSwitch } = deps;

  /** An older snapshot does not take the place of the newer one. What it forbids still counts. */
  function hold(next: PolicySnapshotV1): PolicySnapshotV1 {
    const held = state.get('policy');
    return held && next.at < held.at ? narrower(held, next) : next;
  }

  /** The times of the desktop, by the clock of this host (the lease is read in the same way). */
  function here({ since, next, ...amounts }: Input['envelope'], desktopNow: number) {
    const ahead = desktopNow - clock.now();
    const told = { ...amounts, ...(next ? { next } : {}) };
    if (!since) return told;
    // What was spent has the time of the clock as it was then. If one of the two clocks was set
    // since, the same period would begin later here, and that spend would be lost.
    const before = state.get('envelope');
    const both = (of: (length: 'agentDay' | 'workspaceMonth') => number) => ({
      agentDay: of('agentDay'),
      workspaceMonth: of('workspaceMonth'),
    });
    const now = both((length) => since[length] - ahead);
    const from = both((length) =>
      before?.from && before.theirs?.[length] === since[length]
        ? Math.min(before.from[length], now[length])
        : now[length],
    );
    return { ...told, since: now, theirs: since, from };
  }

  return async (input) => {
    if (!input.enabled) {
      if (state.installs().length) throw new KodaError('host.installs_remain');
      vault.wipe();
      state.clear();
      clocks.look();
      return { ok: true, vaultKey: 'present' };
    }
    const policy = hold(input.policy);
    // Before the policy: a host that stops in between is stopped, and not only half told.
    if (policy.killSwitch && !killSwitch.isEngaged()) await killSwitch.engage();
    state.set({
      ...{
        policy,
        orphanAfterMs: input.orphanAfterMs,
        envelope: here(input.envelope, input.policy.at),
      },
      ...{ webhookBind: input.webhookBind ?? null, enabled: true },
    });
    const vaultKey = vault.enable({ rotate: input.rotateKey === true });
    clocks.look();
    deps.moreToSpend();
    deps.wake();
    return { ok: true, vaultKey };
  };
}

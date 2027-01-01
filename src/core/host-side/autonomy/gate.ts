import type { HeldInstall, ObservedStop } from './ports';
import type { AutonomyState } from './state';
import type { HostTime } from './time';

/** Whether this host may fire an automation now (L24b §5.33, §5.22). Every answer defaults to no. */
export function createGate({ time, state }: { time: Pick<HostTime, 'now'>; state: AutonomyState }) {
  /** A stop that the host made by itself. The desktop never takes it over (§4.8 rule 2). */
  function stopOf({ leaseUntil }: HeldInstall, now = time.now()): ObservedStop | undefined {
    if (state.get('orphaned')) return 'orphan_stopped';
    return leaseUntil !== null && leaseUntil <= now ? 'lease_expired' : undefined;
  }
  const fires = (automationId: string, desired: HeldInstall['desired']): boolean => {
    if (state.get('enabled') !== true || state.quiesced()) return false;
    const install = state.install(automationId);
    return install?.desired === desired && stopOf(install) === undefined;
  };
  return {
    stopOf,
    fires: (automationId: string) => fires(automationId, 'installed'),
    /** A person at the desktop can also ask for a run of one that is paused. */
    starts: (automationId: string) =>
      fires(automationId, 'installed') ||
      (fires(automationId, 'paused') && state.askedByHand(automationId)),
  };
}
export type Gate = ReturnType<typeof createGate>;

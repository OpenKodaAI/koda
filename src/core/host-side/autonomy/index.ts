import type { AutonomyDeps } from './ports';
import { createClocks } from './clocks';
import { createCarried } from './carried';
import { createDelegates } from './delegates';
import { createFiring } from './firing';
import { createGate } from './gate';
import { createLending } from './lending';
import { createSet } from './set';
import { createAutonomyState } from './state';
import { createTime } from './time';
import { createTemplates } from './templates';

export type {
  AutonomyDeps,
  HostFiring,
  InstalledWorker,
  ObservedStop,
  RefreshGrant,
} from './ports';
export type { Carried } from './carried';
export { narrower } from './narrow';
export { createEnvelope, type Envelope } from './envelope';
export { refreshAtVendor } from './refresh';

/** A host that runs automations while its desktop is away (L24b §5.33). */
export function createHostAutonomy(deps: AutonomyDeps) {
  const { db, clock, vault } = deps;
  const state = createAutonomyState(db);
  const time = createTime({ clock, state });
  const gate = createGate({ time, state });
  const lending = createLending(deps);
  const clocks = createClocks(deps, { state, gate, time });
  const templates = createTemplates(deps, state);
  const carried = createCarried(deps);
  const alive = db.conn.prepare('select status from runs where id = ?').pluck();
  let off = () => undefined as void;

  return {
    services: { set: createSet(deps, { state, clocks, clock }) },
    firing: createFiring(deps, { state, gate, templates, lend: lending.lend }),
    /** Agents that a run of an automation may give work to without its desktop. */
    delegates: createDelegates(deps, { templates, carried, lend: lending.lend }),
    carried,
    /** False for every automation that this host must not start now. */
    fires: gate.fires,
    /** It fires again by itself once its desktop has the version of this host (L24b §5.22). */
    waits: (automationId: string) =>
      state.quiesced() && state.install(automationId)?.desired === 'installed',
    /** What an install looks like when the host stopped it by itself. */
    stopOf(automationId: string) {
      const install = state.install(automationId);
      return install && gate.stopOf(install);
    },
    /** Where the desktop lets it listen for webhooks (L24b §5.33.5). */
    bind: () => (state.get('enabled') === true && state.get('webhookBind')) || undefined,
    /** What the installs need is known now, or is new. */
    lend: lending.retry,
    /** The desktop is here: what an install may do is decided as it says now. */
    returned: () => state.set({ orphaned: false }),
    /** The installs were changed by a reconcile, and their leases are new. */
    reconciled(): void {
      state.understood();
      clocks.look();
      lending.retry();
      deps.wake();
    },
    /** Installed automations keep this Core up (L24b §5.13). */
    staysUp: () =>
      state.get('enabled') === true &&
      state.installs().some(({ desired }) => desired !== 'removed'),
    /** Runs that a lease stopped and nobody went on with (`hello`). */
    paused: () => (state.get('leasePaused') ?? []).filter((id) => alive.get(id) === 'paused'),
    start() {
      off = vault.onPut(lending.retry);
      clocks.start();
      lending.retry();
    },
    stop() {
      off();
      clocks.stop();
      lending.stop();
    },
  };
}
export type HostAutonomy = ReturnType<typeof createHostAutonomy>;

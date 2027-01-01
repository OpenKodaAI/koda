import type { WriteTx } from '../../db';
import type { ActionFacts, ComputerRuns } from '../ports';
import type { LiveSession } from './live-session';
import type { Machine } from './machine';
import { grantsOf } from './rows';

/** `kind` of the source that a session writes for what it saw. */
export const OWN_SOURCE = 'computer';
/** The classes with "Allow for this session" (L23 §5.5). */
const GRANTABLE: ReadonlySet<string> = new Set(['navigate', 'pointer', 'keyboard']);
/** A page can lead to many domains. */
const MAX_GRANTS = 200;

export interface Taints extends ActionFacts {
  /** A source other than this session itself (L23 §4.1). Null: a session that does not exist yet. */
  foreign(runId: string, computerSessionId: string | null): boolean;
  /** L09 §5.14: nobody is there to look. */
  unattended(runId: string): boolean;
  /** Reads the sources again. A foreign one empties the grants for good. */
  read(live: LiveSession): void;
}

/**
 * What L09 has to know of a session (L23 §5.5). `ask_every_action` never goes back to 0: the list of
 * sources keeps only the last ones, and a page could push the foreign one out of it.
 */
export function createTaints(deps: {
  machine: Machine;
  runs: Pick<ComputerRuns, 'taintSources'>;
  unattended(runId: string): boolean;
}): Taints {
  const { machine, runs } = deps;

  const foreign: Taints['foreign'] = (runId, id) =>
    runs.taintSources(runId).some(({ kind, ref }) => kind !== OWN_SOURCE || ref !== id);

  const taints: Taints = {
    foreign,
    unattended: deps.unattended,
    read(live) {
      if (live.row.state === 'ended' || live.row.ask_every_action === 1) return;
      if (!foreign(live.actor.runId, live.id)) return;
      machine.apply(live, 'tainted', {
        write: (tx: WriteTx) => machine.rows.askEveryAction(tx, live.id),
      });
    },
    facts({ runId, kind, class: actionClass, domain, escalation }) {
      const live = machine.of(runId, kind);
      if (live) taints.read(live);
      const alone = deps.unattended(runId) || live?.actor.unattended === true;
      const ask = alone || (live ? live.row.ask_every_action === 1 : foreign(runId, null));
      const escalated = (escalation?.length ?? 0) > 0;
      // Without a domain nothing says which pages a grant would cover.
      const grantOffered =
        !ask &&
        !escalated &&
        GRANTABLE.has(actionClass) &&
        (kind === 'desktop' || domain !== undefined);
      const granted =
        grantOffered &&
        live !== undefined &&
        grantsOf(live.row).some(
          (grant) => grant.class === actionClass && (kind === 'desktop' || grant.domain === domain),
        );
      return { computerOwnObservationOnly: !ask, askEveryAction: ask, granted, grantOffered };
    },
    grant(id, { class: actionClass, domain }) {
      const live = machine.live.get(id);
      if (!live) return;
      // A foreign source can have come while the person decided.
      const { kind, actor } = live;
      const at = { runId: actor.runId, kind, class: actionClass, ...(domain ? { domain } : {}) };
      const { grantOffered, granted } = taints.facts(at);
      if (!grantOffered || granted) return;
      const grants = grantsOf(live.row);
      if (grants.length >= MAX_GRANTS) grants.shift();
      grants.push({
        class: actionClass,
        ...(kind === 'browser' && domain ? { domain } : {}),
      });
      machine.save(live, (tx) => machine.rows.grants(tx, id, grants));
    },
  };
  return taints;
}

import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import { createKeyedMutex } from '../../storage';
import type { CoreSession } from '../link/ports';
import type { LocalWay } from '../link/local-way';
import type { Bundles } from './bundles';
import { isTransport } from './link';
import type { HostRunsDeps } from './ports';
import { AT_WORK, runsOfHost } from './rows';

/**
 * The model servers of this computer that the runs of a host use (L24b §5.15). The host reaches one
 * for as long as a run at work there may call it. A way belongs to the link it was opened over, so
 * a new link opens them again.
 */

export interface LocalModels {
  /** The origins of the servers on this computer that the models of a bundle need. */
  origins(bundle: RunBundleV1): readonly string[];
  open(hostId: string, origin: string, signal: AbortSignal): Promise<LocalWay>;
}

interface Opened {
  session: CoreSession;
  ways: Map<string, LocalWay>;
}

export function createLocalModels(
  { db, logger, local }: Pick<HostRunsDeps, 'db' | 'logger' | 'local'>,
  bundles: Pick<Bundles, 'of'>,
) {
  const turns = createKeyedMutex();
  const open = new Map<string, Opened>();
  /** By run. A bundle never changes. */
  const known = new Map<string, readonly string[]>();

  async function wanted(hostId: string): Promise<Set<string>> {
    const rows = runsOfHost(db, hostId, AT_WORK);
    for (const row of rows)
      if (!known.has(row.run_id) && row.bundle_sha256)
        try {
          known.set(row.run_id, local.origins(await bundles.of(row)));
        } catch (error) {
          logger.warn('the bundle of a run is not readable', { runId: row.run_id, error });
        }
    const found = new Set(rows.flatMap(({ run_id }) => known.get(run_id) ?? []));
    const atWork = new Set(rows.map(({ run_id }) => run_id));
    if (known.size > 256) for (const id of known.keys()) if (!atWork.has(id)) known.delete(id);
    return found;
  }

  async function settle(session: CoreSession): Promise<void> {
    const { hostId } = session;
    const origins = await wanted(hostId);
    let here = open.get(hostId);
    if (here && here.session !== session) {
      for (const way of here.ways.values()) await way.close();
      open.delete(hostId);
      here = undefined;
    }
    if (!here) {
      if (!origins.size) return;
      here = { session, ways: new Map() };
      open.set(hostId, here);
    }
    for (const [origin, way] of here.ways)
      if (!origins.has(origin)) {
        here.ways.delete(origin);
        await way.close();
      }
    for (const origin of origins) {
      if (here.ways.has(origin)) continue;
      try {
        here.ways.set(origin, await local.open(hostId, origin, session.signal));
      } catch (error) {
        if (isTransport(error)) throw error;
        // The host finds no server and takes the next model of the run, or refuses it.
        logger.warn('a host does not reach a model server of this computer', { hostId, error });
      }
    }
    if (!here.ways.size) open.delete(hostId);
  }

  return {
    /** Opens what the runs at work need, and closes the rest. */
    settle: (session: CoreSession) => turns.run(session.hostId, () => settle(session)),
  };
}
export type LocalModelWays = ReturnType<typeof createLocalModels>;

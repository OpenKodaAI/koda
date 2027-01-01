import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { ChangeFeed, Db, EventStore, KernelMeta } from '../db';
import { createDomainBus, KodaError, toIso, type Clock, type DomainBus } from '../kernel';
import { createAgentCache } from './agent-cache';
import { cacheShare, createAgentQuota, total } from './agent-quota';
import { createAgentRecount, type AgentMeasures } from './agent-recount';
import type { StorageLayout } from './layout';
import type { AgentAccounting, DiskMonitor, FaultPoint, JobRunner, Jobs } from './ports';

const owner = z.strictObject({ agentId: idSchema('agt') });
const recountPayload = owner.partial();

export interface AccountingPorts extends AgentMeasures {
  domainBus?: DomainBus;
  pathsHeldOpen?(agentId: string): readonly string[];
}

interface Deps extends AccountingPorts {
  layout: StorageLayout;
  db: Db;
  jobs: Jobs;
  runner: JobRunner;
  disk: DiskMonitor;
  meta: KernelMeta;
  clock: Clock;
  events: EventStore;
  feed: ChangeFeed;
  workspaceLimit(): number | null;
  workspaceBytes(): number;
  fault?: FaultPoint;
}

/** Only IDs enter durable jobs. The effective folder and active paths are read at execution. */
export function createAccounting(deps: Deps) {
  const { db, jobs, runner } = deps;
  let automated = true;
  function enqueue(kind: string, agentId?: string) {
    const { id } = jobs.enqueue({
      kind,
      dedupKey: kind + ':' + (agentId ?? '*'),
      payload: agentId ? { agentId } : {},
    });
    runner.poke();
    return { jobId: id };
  }
  const quota = createAgentQuota({
    ...deps,
    domainBus: deps.domainBus ?? createDomainBus(),
    currentFolder(id) {
      if (!deps.agentFolders) throw new KodaError('storage.dir_unavailable');
      return deps.agentFolders(id).outputDir;
    },
    changed(id, usage) {
      if (!automated) return;
      if (usage.recountedAt === null) {
        db.whenIdle(() => enqueue('storage.recount', id));
        return;
      }
      const share = cacheShare(usage);
      if (share !== null && usage.cache > share)
        db.whenIdle(() => enqueue('storage.evictCache', id));
    },
  });
  const cache = createAgentCache({
    ...deps,
    quota,
    pathsHeldOpen(id) {
      if (!deps.pathsHeldOpen) throw new KodaError('storage.dir_unavailable');
      return deps.pathsHeldOpen(id);
    },
  });
  const scan = createAgentRecount({ ...deps, quota, dbFile: deps.layout.db });
  runner.register('storage.recount', (job) =>
    scan.refresh(recountPayload.parse(job.payload).agentId),
  );
  runner.register('storage.staleRecount', () => scan.refresh(undefined, true));
  runner.register('storage.evictCache', async (job) => {
    const { agentId } = owner.parse(job.payload);
    // A durable eviction may run before boot recount, or after output shrank outside Koda.
    await scan.refresh(agentId);
    cache.evict(agentId);
  });

  const accounting: AgentAccounting = {
    ...quota,
    ensureMeasured: scan.ensureMeasured,
    async storage({ id, recount }) {
      await scan.refresh(id, !recount);
      const row = quota.read(id);
      const {
        artifacts,
        memory,
        knowledge,
        cache,
        limitBytes,
        status,
        lastCleanedAt,
        recountedAt,
      } = row;
      if (recountedAt === null || !quota.measuredHere(id)) throw new KodaError('db.busy');
      return {
        ...scan.folders(id),
        limitBytes,
        status,
        usedBytes: total(row),
        breakdown: { artifacts, memory, knowledge, cache },
        recountedAt: toIso(recountedAt),
        ...(lastCleanedAt === null ? {} : { lastCleanedAt: toIso(lastCleanedAt) }),
      };
    },
    recount(id) {
      if (id !== undefined) quota.read(id);
      return enqueue('storage.recount', id);
    },
    clearCache(id) {
      const result = cache.clearCache(id);
      enqueue('storage.recount', id);
      return result;
    },
    rebuild: () => scan.refresh(),
  };
  return {
    accounting,
    boot(safeMode: boolean) {
      automated = !safeMode;
      if (automated && deps.agentFolders && scan.stale()) enqueue('storage.staleRecount');
    },
    stop: scan.stop,
  };
}

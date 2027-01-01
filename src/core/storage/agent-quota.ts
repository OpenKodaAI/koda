import { isId } from '@koda/contracts/ids';
import type { AgentStorage } from '@koda/contracts/entities/agent-import';
import { publishEvent, type Db, type ChangeFeed, type EventPublisher, type WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';
import type { DiskMonitor } from './ports';
import type { AgentQuota, SpaceReservation, UsageDelta } from './agent-usage-ports';

type Breakdown = AgentStorage['breakdown'];
type Status = NonNullable<AgentStorage['status']>;
interface Usage extends Breakdown {
  limitBytes: number | null;
  recountedAt: number | null;
  lastCleanedAt: number | null;
  status: Status;
}

export interface QuotaDeps extends EventPublisher {
  db: Db;
  disk: Pick<DiskMonitor, 'assertWritable'>;
  feed: ChangeFeed;
  clock: Clock;
  workspaceLimit(): number | null;
  workspaceBytes(): number;
  currentFolder?(agentId: string): string;
  changed?(agentId: string, usage: Usage): void;
}

function bytes(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new KodaError('core.internal', { detail: 'invalid storage byte count' });
  return value;
}

export function total(usage: Breakdown): number {
  return bytes(usage.artifacts + usage.memory + usage.knowledge + usage.cache);
}

export function cacheShare(usage: Usage): number | null {
  if (usage.limitBytes === null) return null;
  return Math.max(0, usage.limitBytes - usage.artifacts - usage.memory - usage.knowledge);
}

function statusOf(usage: Usage): Status {
  if (usage.limitBytes === null) return 'ok';
  const used = total(usage);
  if (used >= usage.limitBytes) return 'full';
  return used * 5 >= usage.limitBytes * 4 ? 'near' : 'ok';
}

function addDelta(current: Usage, delta: UsageDelta): Usage {
  const next = { ...current };
  for (const key of ['artifacts', 'knowledge', 'memory', 'cache'] as const) {
    const value = current[key] + (delta[key] ?? 0);
    // A larger deletion than the cached total proves drift. Let the deletion proceed and
    // request a fresh measurement before any further growth can use this projection.
    if (value < 0) next.recountedAt = null;
    next[key] = bytes(Math.max(0, value));
  }
  return next;
}

/** Pending capacity never appears as usage. Every owner releases its lease in finally. */
function hold(
  held: Map<string, number>,
  key: string,
  n: number,
  changed: () => void,
): SpaceReservation {
  held.set(key, bytes((held.get(key) ?? 0) + n));
  changed();
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const remaining = (held.get(key) ?? 0) - n;
      if (remaining) held.set(key, remaining);
      else held.delete(key);
      changed();
    },
  };
}

export function createAgentQuota(deps: QuotaDeps) {
  const { db, feed, clock } = deps;
  const held = new Map<string, number>();
  const revisions = new Map<string, number>();
  const measuredFolders = new Map<string, string>();
  function measuredHere(id: string) {
    if (!deps.currentFolder) return true;
    const folder = measuredFolders.get(id);
    return folder !== undefined && folder === deps.currentFolder(id);
  }
  const revision = (id: string) => revisions.get(id) ?? 0;
  const touch = (id: string) => revisions.set(id, revision(id) + 1);

  function readAll(agentIds: readonly string[]) {
    return db.conn
      .prepare(
        `select a.id, a.storage_limit_bytes limitBytes,a.cache_cleared_at lastCleanedAt,
       u.recounted_at recountedAt, coalesce(u.status,'ok') status,coalesce(u.artifacts_bytes,0) artifacts,
       coalesce(u.memory_bytes,0) memory, coalesce(u.knowledge_bytes,0) knowledge,coalesce(u.cache_bytes,0) cache
       from agents a left join agent_storage_usage u on u.agent_id=a.id
       where a.id in (select value from json_each(?))`,
      )
      .all(JSON.stringify(agentIds)) as (Usage & { id: string })[];
  }

  function read(agentId: string): Usage {
    const [row] = readAll([agentId]);
    if (!row) throw new KodaError('agent.not_found');
    return row;
  }

  function save(tx: WriteTx, agentId: string, next: Usage) {
    if (!isId('agt', agentId)) throw new KodaError('agent.not_found');
    const from = next.status;
    const to = next.recountedAt === null ? from : statusOf(next);
    tx.conn
      .prepare(
        `insert into agent_storage_usage(agent_id,artifacts_bytes,memory_bytes,knowledge_bytes,cache_bytes,status,recounted_at)
      values(?,?,?,?,?,?,?) on conflict(agent_id) do update set
      artifacts_bytes=excluded.artifacts_bytes, memory_bytes=excluded.memory_bytes,
      knowledge_bytes=excluded.knowledge_bytes, cache_bytes=excluded.cache_bytes,
      status=excluded.status,recounted_at=excluded.recounted_at`,
      )
      .run(
        agentId,
        bytes(next.artifacts),
        bytes(next.memory),
        bytes(next.knowledge),
        bytes(next.cache),
        to,
        next.recountedAt,
      );
    if (from !== to)
      publishEvent(
        deps,
        tx,
        'agent.storage_status_changed',
        'system',
        { agentId, from, to },
        { entityKind: 'agent', entityId: agentId },
      );
    feed.append(tx, [{ topic: 'agents', entityId: agentId, op: 'upsert' }]);
    tx.afterCommit(() => {
      touch(agentId);
      deps.changed?.(agentId, { ...next, status: to });
    });
  }

  function assertQuota(agentId: string, n: number) {
    const current = read(agentId);
    if (bytes(n) === 0) return;
    if (current.recountedAt === null || !measuredHere(agentId)) throw new KodaError('db.busy');
    checkLimit(agentId, current, n);
  }

  function checkLimit(agentId: string, current: Usage, n: number) {
    const { limitBytes } = current;
    const usedBytes = total(current);
    if (limitBytes !== null && n > limitBytes - usedBytes - (held.get(agentId) ?? 0))
      throw new KodaError('storage.quota_exceeded', { params: { agentId, usedBytes, limitBytes } });
  }

  const quota: AgentQuota = {
    assertQuota,
    reserve(agentId, n) {
      assertQuota(agentId, n);
      return hold(held, agentId, n, () => touch(agentId));
    },
    reserveWorkspace(n, operation) {
      deps.disk.assertWritable();
      const cap = deps.workspaceLimit();
      const pending = held.get('workspace') ?? 0;
      if (bytes(n) > 0 && cap !== null && n > cap - deps.workspaceBytes() - pending) {
        throw new KodaError(operation === 'upload' ? 'upload.quota' : 'storage.workspace_full');
      }
      return hold(held, 'workspace', n, () => {});
    },
    applyDelta(tx, agentId, delta) {
      save(tx, agentId, addDelta(read(agentId), delta));
    },
  };

  function summaryOf(id: string, usage: Usage) {
    if (usage.recountedAt === null || !measuredHere(id)) return { usedBytes: null, status: null };
    return { usedBytes: total(usage), status: statusOf(usage) };
  }

  return {
    ...quota,
    assertImportQuota(agentId: string) {
      // The newly allocated output directory is empty. Its full initial charge is in this transaction.
      checkLimit(agentId, read(agentId), 0);
    },
    read,
    revision,
    measuredHere,
    pending: (id: string) => held.has(id),
    summary: (id: string) => summaryOf(id, read(id)),
    summaries: (ids: readonly string[]) =>
      new Map(readAll(ids).map((row) => [row.id, summaryOf(row.id, row)])),
    measured(tx: WriteTx, id: string, usage: Breakdown, folder?: string) {
      if (folder !== undefined) tx.afterCommit(() => measuredFolders.set(id, folder));
      save(tx, id, { ...read(id), ...usage, recountedAt: clock.now() });
    },
    onLimitChanged(tx: WriteTx, id: string) {
      save(tx, id, read(id));
    },
    invalidate(tx: WriteTx, id: string) {
      save(tx, id, { ...read(id), recountedAt: null });
    },
  };
}
export type AgentLedger = ReturnType<typeof createAgentQuota>;

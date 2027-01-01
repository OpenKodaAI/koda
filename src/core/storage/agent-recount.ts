import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { AgentStorage } from '@koda/contracts/entities/agent-import';
import { isId } from '@koda/contracts/ids';
import type { Db, KernelMeta } from '../db';
import { KodaError, toIso, type Clock } from '../kernel';
import type { AgentLedger } from './agent-quota';
import type { AgentFolders, FaultPoint } from './ports';
import { createKeyedMutex } from './keyed-mutex';
import { measureStorage } from './measure-storage';

const DAY = 86_400_000;
const BATCH = 1000;
const ATTEMPTS = 3;

export interface AgentMeasures {
  /** Effective folders after the signed permission overlay, including while locked. */
  agentFolders?(agentId: string): AgentFolders;
  /** The index owner accounts for live vector rows in its own physical tables. */
  vectorBytes?(agentId: string): Pick<AgentStorage['breakdown'], 'memory' | 'knowledge'>;
}
interface Deps extends AgentMeasures {
  db: Db;
  meta: KernelMeta;
  clock: Clock;
  quota: AgentLedger;
  dbFile: string;
  fault?: FaultPoint;
}
interface Snapshot {
  agentId: string;
  outputDir: string;
  revision: number;
}

export function createAgentRecount(deps: Deps) {
  const { db, quota, clock } = deps;
  const shutdown = new AbortController();
  const lock = createKeyedMutex();
  // A cascade can invalidate a measured owner without passing through the in-memory ledger.
  // Keep its signal transactional and scoped to the current serialized worker batch.
  db.write(({ conn }) =>
    conn.exec(`
    CREATE TEMP TABLE IF NOT EXISTS invalidated_recounts(agent_id TEXT PRIMARY KEY) STRICT;
    CREATE TEMP TRIGGER IF NOT EXISTS invalidate_recount AFTER UPDATE OF recounted_at ON main.agent_storage_usage
      WHEN NEW.recounted_at IS NULL
      BEGIN INSERT INTO invalidated_recounts VALUES(NEW.agent_id) ON CONFLICT(agent_id) DO NOTHING; END;
  `),
  );
  const invalidated = db.conn.prepare('select 1 from invalidated_recounts where agent_id=?');

  function active(id: string) {
    return (
      isId('agt', id) &&
      !!db.conn.prepare("select 1 from agents where id=? and state<>'deleting'").get(id)
    );
  }

  function folders(id: string) {
    if (!active(id)) throw new KodaError('agent.not_found');
    if (!deps.agentFolders) throw new KodaError('storage.dir_unavailable');
    return deps.agentFolders(id);
  }

  function addVectors(id: string, usage: AgentStorage['breakdown']) {
    if (!deps.vectorBytes) {
      if (db.conn.prepare('select 1 from embedding_spaces limit 1').get())
        throw new KodaError('storage.dir_unavailable');
      return usage;
    }
    const { memory, knowledge } = deps.vectorBytes(id);
    if (
      !Number.isSafeInteger(memory) ||
      memory < 0 ||
      !Number.isSafeInteger(knowledge) ||
      knowledge < 0
    )
      throw new KodaError('storage.dir_unavailable');
    return { ...usage, memory: usage.memory + memory, knowledge: usage.knowledge + knowledge };
  }

  function assertRunning() {
    if (shutdown.signal.aborted) throw new KodaError('rpc.cancelled');
  }

  function snapshot(agentId: string): Snapshot {
    if (quota.pending(agentId)) throw new KodaError('db.busy');
    return { agentId, outputDir: folders(agentId).outputDir, revision: quota.revision(agentId) };
  }

  // The worker never owns the writer. Recheck each owner synchronously with its publication
  // so a committed delta or a newly reserved file cannot be lost to an earlier snapshot.
  function publish(row: Snapshot, usage: AgentStorage['breakdown'] | null | undefined) {
    const { agentId: id } = row;
    if (!active(id)) return true;
    if (
      quota.pending(id) ||
      quota.revision(id) !== row.revision ||
      invalidated.get(id) ||
      folders(id).outputDir !== row.outputDir
    )
      return false;
    if (!usage) throw new KodaError('storage.dir_unavailable');
    const measured = addVectors(id, usage);
    db.write((tx) => quota.measured(tx, id, measured, row.outputDir));
    return true;
  }

  function snapshotAll(ids: readonly string[]) {
    const rows: Snapshot[] = [];
    let error: unknown;
    for (const id of ids) {
      try {
        rows.push(snapshot(id));
      } catch (reason) {
        error ??= reason;
      }
    }
    return { rows, error };
  }

  async function batch(ids: string[]) {
    let error: unknown;
    for (let attempt = 0; ids.length && attempt < ATTEMPTS; attempt++) {
      db.write(({ conn }) => conn.prepare('delete from invalidated_recounts').run());
      const { rows, error: invalid } = snapshotAll(ids);
      error ??= invalid;
      if (!rows.length) break;
      const requests = rows.map(({ agentId, outputDir }) => ({ agentId, outputDir }));
      const usages = await measureStorage(deps.dbFile, requests, shutdown.signal);
      await deps.fault?.('storage.recount.beforeCommit');
      assertRunning();
      ids = [];
      for (const [i, row] of rows.entries()) {
        // Up to 1,000 agents: other work gets its turn between two. `publish` checks each again.
        if (i > 0) await yieldTurn();
        assertRunning();
        try {
          if (!publish(row, usages[i])) ids.push(row.agentId);
        } catch (reason) {
          error ??= reason;
        }
      }
    }
    if (error) throw error;
    if (ids.length) throw new KodaError('db.busy');
  }

  function list(stale: boolean) {
    const due = clock.now() - DAY;
    return db.conn
      .prepare<[], { id: string; at: number | null }>(
        `select a.id, u.recounted_at at from agents a left join agent_storage_usage u on u.agent_id=a.id
      where a.state<>'deleting' order by a.id`,
      )
      .all()
      .filter(({ id, at }) => !stale || at === null || at <= due || !quota.measuredHere(id))
      .map(({ id }) => id);
  }

  function refresh(id?: string, onlyIfNeeded = false) {
    return lock.run('recount', async () => {
      assertRunning();
      if (id !== undefined) {
        if (!active(id)) throw new KodaError('agent.not_found');
        if (!onlyIfNeeded || quota.read(id).recountedAt === null || !quota.measuredHere(id))
          await batch([id]);
        if (!active(id)) throw new KodaError('agent.not_found');
        return;
      }
      const ids = list(onlyIfNeeded);
      for (let i = 0; i < ids.length; i += BATCH) await batch(ids.slice(i, i + BATCH));
      if (!onlyIfNeeded) db.write((tx) => deps.meta.set(tx, 'recount.lastAt', toIso(clock.now())));
    });
  }

  return {
    refresh,
    ensureMeasured: (id: string) => refresh(id, true),
    stale: () => list(true).length > 0,
    folders,
    stop() {
      shutdown.abort();
      return lock.run('recount', () => {});
    },
  };
}

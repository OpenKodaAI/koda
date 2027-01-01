import type { PermissionMode } from '@koda/contracts/entities/conversation';
import type { Id } from '@koda/contracts/ids';
import type { IdGenerator } from '../kernel';
import type { Db } from '../db';
import type { AgentDirectory, DirectoryAgent, EngineEvents, Jobs } from './ports';

/**
 * Test-only fakes for the engine's consumed ports (not exported from `index.ts`; only this
 * module's `*.test.ts` files use them).
 */

export interface FakeAgentDirectory extends AgentDirectory {
  /** Adds an agent: a minimal `agents` row (the conversations FK needs it) and its directory entry. */
  add(name: string, permissionMode?: PermissionMode): Id<'agt'>;
  rename(id: string, name: string): void;
  /** Sets the agent's model choice (L10 §2 `provider_id`, `model_id`). */
  setModel(id: string, providerId: string | null, modelId: string | null): void;
}

export function fakeAgentDirectory(db: Db, ids: IdGenerator): FakeAgentDirectory {
  const agents = new Map<string, DirectoryAgent>();
  let sortKey = 0;
  return {
    get: (id) => agents.get(id),
    add(name, permissionMode = 'ask') {
      const id = ids.next('agt');
      sortKey += 1;
      db.write((tx) =>
        tx.conn
          .prepare(
            `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
               output_dir, perm_mode, sort_key, created_at, updated_at)
             values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', ?, ?, 0, 0)`,
          )
          .run(id, name, name.toLowerCase(), permissionMode, sortKey),
      );
      agents.set(id, { id, name, permissionMode });
      return id;
    },
    rename(id, name) {
      const agent = agents.get(id);
      if (agent) agents.set(id, { ...agent, name });
    },
    setModel(id, providerId, modelId) {
      const agent = agents.get(id);
      if (agent) agents.set(id, { ...agent, providerId, modelId });
    },
  };
}

export interface RecordingJobs extends Jobs {
  readonly queued: Parameters<Jobs['enqueue']>[1][];
  /** Runs every queued job of `kind` through its registered handler. */
  runAll(kind: string): void;
}

export function recordingJobs(): RecordingJobs {
  const handlers = new Map<string, (payload: Record<string, unknown>) => void>();
  const queued: RecordingJobs['queued'] = [];
  return {
    queued,
    register: (kind, handler) => handlers.set(kind, handler),
    enqueue: (_tx, job) => queued.push(job),
    runAll(kind) {
      for (const job of queued.filter((j) => j.kind === kind)) {
        handlers.get(kind)?.(job.payload ?? {});
      }
    },
  };
}

export interface RecordingBus extends EngineEvents {
  readonly emitted: { name: string; payload: unknown }[];
}

export function recordingBus(): RecordingBus {
  const emitted: RecordingBus['emitted'] = [];
  return { emitted, emit: (name, payload) => emitted.push({ name, payload }) };
}

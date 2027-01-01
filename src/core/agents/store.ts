import type { AgentCoveredWrites } from './ports';
import type { Db } from '../db';

/** Row access for the `agents` tables (L10 §2). Every statement is prepared once. */

export interface AgentRow {
  id: string;
  name: string;
  name_key: string;
  role: string;
  description: string;
  mascot_seed: string;
  mascot_shape: string;
  mascot_hue: string;
  mascot_accessory: string;
  provider_id: string | null;
  model_id: string | null;
  effort: string;
  fallback_model_id: string | null;
  fallback_allow_crossing: number;
  credential_id: string | null;
  temperature: number | null;
  max_output_tokens: number | null;
  compact_policy: string;
  instructions_version: number;
  memory_enabled: number;
  external_memory: string;
  external_knowledge: number;
  external_runtime_acks: string;
  knowledge_auto_inject: number;
  perm_mode: string;
  perm_send: number;
  perm_spend: number;
  perm_delete: number;
  perm_publish: number;
  perm_audience: string;
  browser_profile: string;
  output_dir: string;
  restrict_to_output_dir: number;
  storage_limit_bytes: number | null;
  task_limit: number;
  max_steps_per_run: number;
  max_run_minutes: number;
  state: 'active' | 'paused' | 'archived' | 'deleting';
  state_before_archive: 'active' | 'paused' | null;
  origin: string;
  origin_ref: string | null;
  sort_key: number;
  rev: number;
  created_at: number;
  updated_at: number;
}

export interface VersionRow {
  version: number;
  text: string;
  author: 'user' | 'import' | 'template';
  created_at: number;
}

/** Columns an insert sets (every other column takes its §2 default). */
export type AgentInsert = Omit<
  AgentRow,
  | 'instructions_version'
  | 'state'
  | 'state_before_archive'
  | 'rev'
  | 'fallback_model_id'
  | 'credential_id'
  | 'temperature'
  | 'max_output_tokens'
  | 'compact_policy'
  | 'memory_enabled'
  | 'knowledge_auto_inject'
  | 'restrict_to_output_dir'
  | 'storage_limit_bytes'
  | 'task_limit'
  | 'max_steps_per_run'
  | 'max_run_minutes'
> &
  Partial<AgentRow>;

const INSERT_COLUMNS = [
  'id',
  'name',
  'name_key',
  'role',
  'description',
  'mascot_seed',
  'mascot_shape',
  'mascot_hue',
  'mascot_accessory',
  'provider_id',
  'model_id',
  'effort',
  'fallback_model_id',
  'fallback_allow_crossing',
  'credential_id',
  'temperature',
  'max_output_tokens',
  'compact_policy',
  'memory_enabled',
  'external_memory',
  'external_knowledge',
  'external_runtime_acks',
  'knowledge_auto_inject',
  'perm_mode',
  'perm_send',
  'perm_spend',
  'perm_delete',
  'perm_publish',
  'perm_audience',
  'browser_profile',
  'output_dir',
  'restrict_to_output_dir',
  'storage_limit_bytes',
  'task_limit',
  'max_steps_per_run',
  'max_run_minutes',
  'origin',
  'origin_ref',
  'sort_key',
  'created_at',
  'updated_at',
] as const;

/** §2 defaults of the columns `AgentInsert` may leave out. */
const DEFAULTS: Partial<AgentRow> = {
  fallback_model_id: null,
  credential_id: null,
  temperature: null,
  max_output_tokens: null,
  compact_policy: 'auto',
  memory_enabled: 1,
  knowledge_auto_inject: 1,
  restrict_to_output_dir: 1,
  storage_limit_bytes: 5_368_709_120,
  task_limit: 2,
  max_steps_per_run: 60,
  max_run_minutes: 30,
};

/** Columns `update` may set. */
export type AgentColumns = Partial<Omit<AgentRow, 'id' | 'created_at'>>;

export type AgentStore = ReturnType<typeof createAgentStore>;

interface ContentCounts {
  memory: number;
  knowledge: number;
  artifacts: number;
  routines: number;
}

export function createAgentStore(db: Db, covered?: AgentCoveredWrites) {
  const c = db.conn;
  const byId = c.prepare("select * from agents where id = ? and state != 'deleting'");
  const anyById = c.prepare('select * from agents where id = ?');
  const insertStmt = c.prepare(
    `insert into agents (${INSERT_COLUMNS.join(', ')}) values (${INSERT_COLUMNS.map((k) => `@${k}`).join(', ')})`,
  );
  const listPage = c.prepare(
    `select * from agents where state in (select value from json_each(?))
       and (sort_key > ? or (sort_key = ? and id > ?)) order by sort_key, id limit ?`,
  );
  const nonArchived = c.prepare(
    "select * from agents where state in ('active', 'paused') order by sort_key, id",
  );
  const countsStmt = c.prepare(
    `select coalesce(sum(state in ('active', 'paused')), 0) as live,
            coalesce(sum(state != 'deleting'), 0) as total from agents`,
  );
  const names = c.prepare("select id, name from agents where state != 'deleting'");
  const firstCreated = c
    .prepare(
      "select id from agents where state in ('active', 'paused') order by created_at, id limit 1",
    )
    .pluck();
  const outputDirs = c.prepare(
    "select id,output_dir from agents where state != 'deleting' order by sort_key,id",
  );
  const dirs = c.prepare(
    `select id as agent_id, output_dir as path from agents
     union all select agent_id, path from agent_extra_dirs`,
  );
  const maxSort = c.prepare('select coalesce(max(sort_key), 0) from agents').pluck();
  const deleting = c.prepare("select id from agents where state = 'deleting'").pluck();
  const versions = c.prepare(
    'select version, text, author, created_at from agent_instruction_versions where agent_id = ? order by version desc',
  );
  const version = c.prepare(
    'select version, text, author, created_at from agent_instruction_versions where agent_id = ? and version = ?',
  );
  const insertVersion = c.prepare(
    'insert into agent_instruction_versions (agent_id, version, text, author, created_at) values (?, ?, ?, ?, ?)',
  );
  const pruneVersions = c.prepare(
    `delete from agent_instruction_versions where agent_id = ? and version != 1 and version not in
       (select version from agent_instruction_versions where agent_id = ? order by version desc limit ?)`,
  );
  const extraDirs = c.prepare(
    'select path, access from agent_extra_dirs where agent_id = ? order by added_at, path',
  );
  const clearDirs = c.prepare('delete from agent_extra_dirs where agent_id = ?');
  const insertDir = c.prepare(
    'insert into agent_extra_dirs (agent_id, path, access, added_at) values (?, ?, ?, ?)',
  );

  const counts = c.prepare(`select a.value id,
    (select count(*) from memories where agent_id=a.value and status='active') memory,
    (select count(*) from knowledge_items where agent_id=a.value and status<>'deleting') knowledge,
    (select coalesce(sum(json_array_length(manifest,'$.routines')),0)
       from agent_imports where state='committed' and json_extract(manifest,'$.agentId')=a.value)
     + (select count(*) from automations where agent_id=a.value and owner_kind='agent') routines,
    (select count(*) from artifacts where agent_id=a.value and state='present') artifacts
    from json_each(?) a`);
  return {
    contentCountsOf(ids: readonly string[]) {
      const rows = counts.all(JSON.stringify(ids)) as ({ id: string } & ContentCounts)[];
      return new Map(rows.map(({ id, ...count }) => [id, count as ContentCounts]));
    },
    get: (id: string) => byId.get(id) as AgentRow | undefined,
    getAny: (id: string) => anyById.get(id) as AgentRow | undefined,
    insert(row: AgentInsert): void {
      insertStmt.run({ ...DEFAULTS, ...row });
    },
    update(id: string, columns: AgentColumns): void {
      const keys = Object.keys(columns);
      if (keys.length === 0) return;
      const sets = keys.map((k) => `${k} = @${k}`).join(', ');
      c.prepare(`update agents set ${sets} where id = @id`).run({ ...columns, id });
    },
    remove: (id: string) => c.prepare('delete from agents where id = ?').run(id),
    page(states: readonly string[], after: { sortKey: number; id: string }, limit: number) {
      const { sortKey, id } = after;
      return listPage.all(JSON.stringify(states), sortKey, sortKey, id, limit) as AgentRow[];
    },
    nonArchived: () => nonArchived.all() as AgentRow[],
    counts: () => countsStmt.get() as { live: number; total: number },
    names: () => names.all() as { id: string; name: string }[],
    firstCreated: () => firstCreated.get() as string | undefined,
    outputDirs: () =>
      (outputDirs.all() as Pick<AgentRow, 'id' | 'output_dir'>[]).map(
        (a) => covered?.storage(a.id).outputDir ?? a.output_dir,
      ),
    // Reserving a stored folder prevents configuration overlap but never grants file access.
    reservedOutputs: () =>
      (outputDirs.all() as Pick<AgentRow, 'output_dir'>[]).map((a) => a.output_dir).filter(Boolean),
    /** Every output folder and extra folder, with its agent (§5.2 slug ownership, §5.5). */
    dirs: () => dirs.all() as { agent_id: string; path: string }[],
    nextSortKey: () => (maxSort.get() as number) + 1,
    deletingIds: () => deleting.all() as string[],
    versions: (id: string) => versions.all(id) as VersionRow[],
    version: (id: string, v: number) => version.get(id, v) as VersionRow | undefined,
    insertVersion(id: string, v: number, text: string, author: VersionRow['author'], at: number) {
      insertVersion.run(id, v, text, author, at);
    },
    /** Keeps version 1 and the newest `keep` versions (§2). */
    pruneVersions: (id: string, keep: number) => pruneVersions.run(id, id, keep),
    extraDirs: (id: string) => extraDirs.all(id) as { path: string; access: 'read' | 'write' }[],
    replaceExtraDirs(id: string, list: readonly { path: string; access: string }[], at: number) {
      clearDirs.run(id);
      for (const d of list) insertDir.run(id, d.path, d.access, at);
    },
  };
}

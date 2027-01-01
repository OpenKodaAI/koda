import { visibleTo, type Audience } from './definition';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import type { CoveredChange } from '../../secrets';
import { canonicalJson } from '../../tools';
import { stale } from './plan';
import type { Observed, ServerRow } from './records';

const TABLE = 'tool_definitions';
export interface IndexSigning {
  unlocked(): boolean;
  effective?(table: string, key: string): Record<string, string | number | null> | null | undefined;
  write<T>(changes: readonly CoveredChange[], fn: (tx: WriteTx, ticket: unknown) => T): Promise<T>;
  signStored(tx: WriteTx, table: string, key: string, ticket: unknown): string;
  apply(tx: WriteTx, ticket: unknown): void;
  remove<T>(
    keys: (conn: WriteTx['conn']) => readonly { table: string; key: string }[],
    by: Principal,
    commit: (tx: WriteTx) => T,
  ): Promise<T>;
}
export interface IndexEntry {
  row: Observed;
  timeout: number;
}
type Index = Map<string, IndexEntry>;

export interface IndexedTool {
  name: string;
  hash: string;
  risk: readonly ToolClass[];
  tokenEstimate: number;
  tool: {
    description?: string | undefined;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown> | undefined;
  };
}
export type ToolIndex = ReadonlyMap<string, { row: IndexedTool; timeout: number }>;
export type NativeIndex = (integrationId: string) => ToolIndex;
export function includeNative(rows: ToolIndex, native: ToolIndex | undefined): ToolIndex {
  if (!native?.size) return rows;
  const combined = new Map(rows);
  for (const [name, item] of native) {
    if (combined.has(name) || name !== item.row.name) throw new KodaError('tool.name_conflict');
    combined.set(name, item);
  }
  return combined;
}
type Owner = Pick<ServerRow, 'id' | 'integration_id'>;
interface Plan {
  entries: ToolIndex;
  additions: string[];
  removed: string[];
  origin: 'integration' | 'mcp';
  ref: string;
}

export function available(row: Observed, audience: Audience) {
  return (
    row.enabled &&
    row.state === 'approved' &&
    row.hash === row.approvedHash &&
    visibleTo(row.tool, audience)
  );
}

// The shared search index should prefer model metadata over an app-only default.
export function addPreferred(index: Index, entry: IndexEntry) {
  const { row } = entry;
  const previous = index.get(row.name);
  if (!previous || (!visibleTo(previous.row.tool, 'model') && visibleTo(row.tool, 'model')))
    index.set(row.name, entry);
}

export function project(
  server: ServerRow,
  rows: Observed[],
  enabled: boolean,
  alternatives: readonly IndexEntry[],
): Index {
  const result: Index = new Map();
  const include = (entry: IndexEntry) => {
    if (available(entry.row, 'index')) addPreferred(result, entry);
  };
  if (!server.is_default) for (const item of alternatives) include(item);
  if (enabled) for (const row of rows) include({ row, timeout: server.call_timeout_ms });
  if (server.is_default) for (const item of alternatives) include(item);
  return result;
}
function plan(conn: Db['conn'], server: Owner, entries: ToolIndex): Plan {
  const origin = server.integration_id ? 'integration' : 'mcp';
  const ref = server.integration_id ?? server.id;
  const existing = new Set(
    conn
      .prepare<[string, string], { name: string }>(
        'SELECT name FROM tool_definitions WHERE origin=? AND origin_ref=? ORDER BY name',
      )
      .all(origin, ref)
      .map((r) => r.name),
  );
  const additions = [...entries.keys()].filter((n) => !existing.has(n)).sort();
  return { origin, ref, entries, additions, removed: [...existing].filter((n) => !entries.has(n)) };
}
const sql = `INSERT INTO tool_definitions(name,origin,origin_ref,group_key,
    description,input_schema,output_schema,classes,taints,deferred_default,timeout_ms,
    timeout_max_ms,definition_hash,token_estimate,updated_at)
    VALUES(@name,@origin,@ref,@origin,@description,@input,@output,@classes,1,1,@timeout,
    @timeout,@hash,@tokens,@now) ON CONFLICT(name) DO UPDATE SET
    group_key=excluded.group_key,description=excluded.description,input_schema=excluded.input_schema,
    output_schema=excluded.output_schema,classes=excluded.classes,taints=1,deferred_default=1,
    timeout_ms=excluded.timeout_ms,timeout_max_ms=excluded.timeout_max_ms,
    definition_hash=excluded.definition_hash,token_estimate=excluded.token_estimate,updated_at=excluded.updated_at
    WHERE origin=excluded.origin AND origin_ref=excluded.origin_ref`;
const identity = (...parts: (string | number)[]) => parts.join('|');
/** What each row of the owner says now. The hash covers the texts and the schemas. */
function stored(tx: WriteTx, { origin, ref }: Plan) {
  const rows = tx.conn
    .prepare<
      [string, string],
      { name: string; hash: string; classes: string; tokens: number; timeout: number }
    >(
      `SELECT name,definition_hash hash,classes,token_estimate tokens,timeout_ms timeout
       FROM tool_definitions WHERE origin=? AND origin_ref=?`,
    )
    .all(origin, ref);
  return new Map(rows.map((r) => [r.name, identity(r.hash, r.classes, r.tokens, r.timeout)]));
}
function materialize(tx: WriteTx, plan: Plan, now: number) {
  const remove = tx.conn.prepare(
    'DELETE FROM tool_definitions WHERE origin=? AND origin_ref=? AND name=?',
  );
  for (const name of plan.removed) remove.run(plan.origin, plan.ref, name);
  const upsert = tx.conn.prepare(sql);
  const kept = stored(tx, plan);
  for (const [name, { row, timeout }] of plan.entries) {
    const { tool } = row;
    if (kept.get(name) === identity(row.hash, canonicalJson(row.risk), row.tokenEstimate, timeout))
      continue;
    const result = upsert.run({
      name,
      origin: plan.origin,
      ref: plan.ref,
      description: (tool.description ?? '').slice(0, 1024),
      input: canonicalJson(tool.inputSchema),
      output: tool.outputSchema ? canonicalJson(tool.outputSchema) : null,
      classes: canonicalJson(row.risk),
      hash: row.hash,
      tokens: row.tokenEstimate,
      timeout,
      now,
    });
    if (!result.changes) throw new KodaError('tool.name_conflict');
  }
}

/** For a host, whose desktop has checked what its tools may do: one step of a longer write. */
export function placeIndex(tx: WriteTx, owner: Owner, rows: ToolIndex, now: number): void {
  // A tool can move between this computer and the desktop with the next run.
  const other = tx.conn.prepare(
    "DELETE FROM tool_definitions WHERE name=? AND origin<>'native' AND (origin<>? OR origin_ref<>?)",
  );
  const next = plan(tx.conn, owner, rows);
  for (const name of rows.keys()) other.run(name, next.origin, next.ref);
  materialize(tx, next, now);
}

export async function updateIndex<T>(
  db: Db,
  sign: IndexSigning,
  server: Owner,
  rows: ToolIndex,
  now: number,
  by: Principal,
  commit: (tx: WriteTx, signed: boolean) => T,
) {
  const expected = plan(db.conn, server, rows);
  function write(tx: WriteTx, signed = false) {
    const actual = plan(tx.conn, server, rows);
    if (
      canonicalJson(actual.additions) !== canonicalJson(expected.additions) ||
      canonicalJson(actual.removed) !== canonicalJson(expected.removed)
    )
      stale();
    const result = commit(tx, signed);
    materialize(tx, actual, now);
    return result;
  }
  const { removed, additions } = expected;
  if (!removed.length && !additions.length) return db.write(write);
  if (sign.unlocked()) {
    const changes: CoveredChange[] = [
      ...removed.map((key) => ({ table: TABLE, key, op: 'delete' as const })),
      ...additions.map((key) => ({ table: TABLE, key, op: 'insert' as const })),
    ];
    try {
      return await sign.write(changes, (tx, ticket) => {
        const result = write(tx, true);
        if (!additions.length) sign.apply(tx, ticket);
        for (const key of additions) sign.signStored(tx, TABLE, key, ticket);
        return result;
      });
    } catch (error) {
      if (!isKodaError(error) || error.code !== 'vault.locked') throw error;
    }
  }
  if (!removed.length) return db.write(write);
  return sign.remove(() => removed.map((key) => ({ table: TABLE, key })), by, write);
}

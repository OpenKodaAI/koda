import type { Buffer } from 'node:buffer';
import Database from 'better-sqlite3';
import type { ToolDefinitionView } from '@koda/contracts/entities/tool';
import { sha256 } from '../registry/definition';
import { loadedNames } from '../registry/layout';
import { toolDescription } from '../registry/dynamic';
import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { Clock } from '../../kernel';
import type { ToolSessionLog } from '../ports';
import { MAX_LOADED_DEFERRED, TOOL_SEARCH, type Registry } from '../registry/registry';
import { availability } from '../registry/availability';
import { GROUP_TIMEOUTS, defineTool, type ToolCtx } from '../registry/spec';

/**
 * `tool_search` (L08 §5.8, AC 16): FTS5 BM25 over `tool_definitions_fts`, loading the matches into
 * `session_tools` from the next step (`tools.loaded`). At most 64 loaded deferred tools per
 * session: the least recently used is evicted.
 */

export interface ToolSearchDeps {
  db: Db;
  clock: Clock;
  log: Pick<ToolSessionLog, 'append'>;
  registry: Registry;
}

/** Words of the query as an FTS5 OR of prefix terms (no FTS syntax reaches the engine). */
export function ftsQuery(query: string): string | null {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const unique = [...new Set(words)].slice(0, 16);
  return unique.length === 0 ? null : unique.map((w) => `"${w}"*`).join(' OR ');
}

/** Loads `names` into the session, evicting the least recently used beyond 64. */
export function loadTools(tx: WriteTx, sessionId: string, names: readonly string[], now: number) {
  const upsert = tx.conn.prepare(
    `insert into session_tools (session_id, tool_name, loaded_at, last_used_at) values (?, ?, ?, ?)
     on conflict (session_id, tool_name) do update set last_used_at = excluded.last_used_at`,
  );
  for (const name of names) upsert.run(sessionId, name, now, now);
  tx.conn
    .prepare(
      `delete from session_tools where session_id = ? and tool_name in (
         select tool_name from session_tools where session_id = ?
         order by last_used_at desc, loaded_at desc, tool_name limit -1 offset ?)`,
    )
    .run(sessionId, sessionId, MAX_LOADED_DEFERRED);
}

/** A call of a loaded deferred tool keeps it from eviction. */
export function touchLoaded(tx: WriteTx, sessionId: string, name: string, now: number) {
  tx.conn
    .prepare('update session_tools set last_used_at = ? where session_id = ? and tool_name = ?')
    .run(now, sessionId, name);
}

const Input = z
  .object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(10).default(5) })
  .strict();

type LoadDeps = Omit<ToolSearchDeps, 'clock'>;
type Loader = Pick<ToolCtx, 'sessionId' | 'runId' | 'agentId' | 'clock'> & { stepId?: string };
function publish(deps: LoadDeps, ctx: Loader, names: string[]) {
  if (!names.length) return;
  deps.db.write((tx) => {
    loadTools(tx, ctx.sessionId, names, ctx.clock.now());
    deps.log.append(tx, {
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      stepId: ctx.stepId ?? null,
      type: 'tools.loaded',
      payload: { runId: ctx.runId, names },
    });
  });
}

export function loadToolNames(deps: LoadDeps, ctx: ToolCtx, requested: readonly string[]) {
  const wanted = new Set(requested);
  const names = deps.registry
    .discover(availability(deps.db, ctx))
    .filter(
      (tool) =>
        tool.enabled &&
        tool.deferred &&
        (wanted.has(tool.name) ||
          (tool.origin === 'integration' && !!tool.originRef && wanted.has(tool.originRef))),
    );
  publish(
    deps,
    ctx,
    names.slice(0, MAX_LOADED_DEFERRED).map((tool) => tool.name),
  );
}

/** So many of them for one connection, so that naming it does not push out what the session uses. */
const LOADED_BY_NAME = 24;

/**
 * Loads the tools of integrations and MCP servers that the person named with `@` (L19 §5.1.2), and
 * says which ones the agent has of each. It gives the agent nothing that it could not search for.
 */
export function loadConnections(
  deps: LoadDeps,
  ctx: Omit<Loader, 'stepId'>,
  origins: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>();
  const wanted = new Set(origins);
  const load: string[] = [];
  for (const tool of deps.registry.discover(availability(deps.db, ctx))) {
    const { originRef, name } = tool;
    if (!tool.enabled || tool.origin === 'native' || !originRef || !wanted.has(originRef)) continue;
    const names = found.get(originRef) ?? [];
    found.set(originRef, names);
    names.push(name);
    if (tool.deferred && names.length <= LOADED_BY_NAME) load.push(name);
  }
  publish(deps, ctx, load.slice(0, MAX_LOADED_DEFERRED));
  return found;
}

const MAX_INDEX_BYTES = 8 * 1024 * 1024;
function body(description: string) {
  if (!description.startsWith('<untrusted_content ')) return description;
  return description.split('\n').slice(1, -1).join('\n');
}

function ranked(
  index: Database.Database,
  query: string,
  views: ToolDefinitionView[],
  loaded: ReadonlySet<string>,
  limit: number,
) {
  const rows = index
    .prepare<[string], number>(
      'select rowid from tool_definitions_fts where tool_definitions_fts match ? order by bm25(tool_definitions_fts),rowid',
    )
    .pluck();
  const tools = [];
  for (const id of rows.iterate(query)) {
    const view = views[id - 1];
    if (!view?.deferred || loaded.has(view.name) || view.name === TOOL_SEARCH) continue;
    tools.push({ name: view.name, description: toolDescription(view.description, true) });
    if (tools.length === limit) break;
  }
  return tools;
}

// Keep at most one contentless image. Its row ids are positions in the freshly
// authorized name order, never permission, session state or a dispatch target.
function scopedSearch() {
  let previous: { digest: string; image: Buffer } | undefined;
  return (
    views: ToolDefinitionView[],
    query: string | null,
    loaded: Set<string>,
    limit: number,
  ) => {
    if (query === null) {
      previous = undefined;
      return [];
    }
    const docs = views.map((v) => [v.name, body(v.description)] as const);
    const digest = sha256(JSON.stringify(docs));
    const reusable = previous?.digest === digest ? previous.image : undefined;
    previous = undefined;
    const index = new Database(reusable ?? ':memory:');
    try {
      if (!reusable) {
        index.exec(`CREATE VIRTUAL TABLE tool_definitions_fts USING fts5(
        name, description, content='', tokenize='unicode61 remove_diacritics 2')`);
        const insert = index.prepare(
          'insert into tool_definitions_fts(name,description) values (?,?)',
        );
        index.transaction(() => {
          for (const [name, text] of docs) insert.run(name, text);
        })();
      }
      const image = reusable ?? index.serialize();
      if (image.length <= MAX_INDEX_BYTES) previous = { digest, image };
      return ranked(index, query, views, loaded, limit);
    } finally {
      index.close();
    }
  };
}

export function toolSearchTool(deps: ToolSearchDeps) {
  const matches = scopedSearch();
  return defineTool<z.infer<typeof Input>, { tools: { name: string; description: string }[] }>({
    name: TOOL_SEARCH,
    group: 'meta',
    origin: 'native',
    description:
      'Search the tools that are not loaded yet (native, integration and MCP). Matching tools become callable from your next step.',
    input: Input,
    classes: [],
    taints: false,
    timeout: GROUP_TIMEOUTS.meta,
    maxResultTokens: 2_000,
    concurrency: 'serial',
    deferred: false,
    view: {
      kind: 'search',
      labelKey: 'tool.label.searched',
      activityKey: 'tool.activity.searching',
      target: (i) => i.query,
    },
    available: () => true,
    execute(input, ctx) {
      const match = ftsQuery(input.query);
      const loaded = new Set(loadedNames(deps.db, ctx.sessionId));
      const views = deps.registry.discover(availability(deps.db, ctx));
      const tools = matches(views, match, loaded, input.limit);
      publish(
        deps,
        ctx,
        tools.map((t) => t.name),
      );
      return Promise.resolve({ output: { tools } });
    },
  });
}

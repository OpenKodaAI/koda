import * as z from 'zod';
import type {
  ToolClass,
  ToolDefinitionDetail,
  ToolDefinitionView,
} from '@koda/contracts/entities/tool';
import type { Db, EventStore, SettingsRepository } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import { TOOL_CLASSES } from '@koda/contracts/entities/tool';
import { layout, TOOL_SEARCH } from './layout';
import {
  matches,
  dynamicCandidate,
  dynamicView,
  dynamicViews,
  entriesFor,
  visibleTo,
} from './dynamic';
import { availability } from './availability';
import type {
  DynamicToolContext,
  DynamicToolSource,
  DynamicToolDefinition,
  EffectiveToolDefinition,
  ModelToolDefinition,
  ToolCoveredWrites,
  ToolRegistry,
} from '../ports';
import { normaliseToolName } from './definition';
import { effectiveClasses, sortClasses } from './effective';
import { declaredOf, coveredValues, type DefinitionRow, readRow, readRows, toView } from './rows';
import type { AnyToolSpec, AvailabilityCtx } from './spec';
import { syncDefinitions, type SyncResult } from './sync';

/** The tool registry (L08 §5.1, §5.8): specs in memory, rows in `tool_definitions`. */

/** §5.8 core groups: always loaded. */
export const ALWAYS_LOADED_GROUPS: ReadonlySet<string> = new Set([
  'files',
  'shell',
  'web',
  'ui',
  'memory',
  'knowledge',
  'skills',
  'artifacts',
  'tasks',
  // Only a run that has a channel is offered these (`available`).
  'channel',
  'git',
  'forge',
  'secrets',
  'meta',
]);
export { TOOL_SEARCH, MAX_LOADED_DEFERRED } from './layout';

export interface ExposureCtx {
  runId: string;
  sessionId: string;
  agentId: string;
  visible: readonly ToolClass[];
  tainted: boolean;
  /** The model's context window in tokens; `null` when unknown (only the threshold applies). */
  contextWindow: number | null;
}

export interface Registry extends ToolRegistry {
  register(spec: AnyToolSpec): void;
  spec(name: string): AnyToolSpec | undefined;
  specs(): readonly AnyToolSpec[];
  sync(): SyncResult;
  view(name: string, ctx?: DynamicToolContext): ToolDefinitionView;
  overrideSource(
    name: string,
  ): Pick<DynamicToolDefinition, 'hash' | 'declared' | 'defaults' | 'originRef'>;
  discover(ctx: AvailabilityCtx): ToolDefinitionView[];
  sessionSelection(ctx: AvailabilityCtx): () => ToolDefinitionView[];
  dynamic(name: string, ctx?: DynamicToolContext): EffectiveToolDefinition | undefined;
  definitionsFor(runId: string, visible: readonly ToolClass[]): readonly ToolDefinitionDetail[];
  /** L07 also needs withheld entries for category totals. */
  contextFor(
    runId: string,
    visible: readonly ToolClass[],
    contextWindow?: number | null,
  ): readonly (ToolDefinitionDetail & { onDemand?: boolean })[];
  detail(name: string): ToolDefinitionDetail;
  /** Effective classes of one call (declared or dynamic ∪ override; §5.3 step 3). */
  effectiveFor(name: string, declared: readonly ToolClass[]): ToolClass[];
  enabled(name: string): boolean;
  /** Exposed definitions in context order: always-loaded, then loaded deferred tools. */
  exposed(ctx: ExposureCtx): { names: string[]; deferredActive: boolean };
  /**
   * Every exposed definition, for a CLI. It reads its tools once and defers them by itself, so what
   * `tool_search` loads would never reach it (R5858).
   */
  modelDefinitions(ctx: ExposureCtx): ModelToolDefinition[];
}

export interface RegistryDeps {
  db: Db;
  clock: Clock;
  events: EventStore;
  settings: SettingsRepository;
  covered: ToolCoveredWrites;
  dynamic?: DynamicToolSource;
  /** Beside the tool's own `available`: on a host, what the desktop gave to the run (L24b §5.15). */
  offered?(name: string, ctx: AvailabilityCtx): boolean;
  /** On a host: the tools whose owner is the desktop (L24b §5.19). */
  divert?(spec: AnyToolSpec): AnyToolSpec;
}

const InputSchema = z.record(z.string(), z.unknown());

export function createRegistry(deps: RegistryDeps): Registry {
  const specs = new Map<string, AnyToolSpec>();
  const lookup = (name: string) => {
    const found = readRow(deps.db, name);
    if (!found) deps.covered.checkMissing?.();
    return found;
  };
  const missing = (name: string) => new KodaError('tool.not_found', { params: { name } });
  const source = deps.dynamic;
  function project(row: DefinitionRow, def?: DynamicToolDefinition) {
    const spec = specs.get(row.name);
    if (row.origin === 'native' && spec)
      return toView(row, spec, deps.covered, ALWAYS_LOADED_GROUPS);
    if (!spec && matches(row, def)) {
      const entry = dynamicCandidate(row, def);
      return dynamicView(
        entry,
        coveredValues(entry.permission, deps.covered),
        ALWAYS_LOADED_GROUPS,
      );
    }
    return undefined;
  }
  const context = (ctx: DynamicToolContext) => {
    const { agentId, sessionId, runId } = ctx;
    return {
      agentId,
      ...(ctx.appServerId ? { appServerId: ctx.appServerId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(runId ? { runId } : {}),
    };
  };
  function visibility(ctx: DynamicToolContext) {
    return source?.visible?.(context(ctx)) ?? TOOL_CLASSES;
  }
  function one(name: string, ctx?: DynamicToolContext) {
    const row = lookup(name);
    if (!row) return undefined;
    const def =
      row.origin === 'native' ? undefined : source?.lookup(name, ctx ? context(ctx) : undefined);
    const view = project(row, def);
    return view ? { view, def, row } : undefined;
  }
  function liveDefinitions(ctx?: AvailabilityCtx, projection?: 'sessionTotals') {
    const live = new Map<string, DynamicToolDefinition>();
    const input: DynamicToolContext | undefined = ctx ? context(ctx) : undefined;
    if (input && projection) input.sessionTotals = true;
    for (const def of source?.list(input) ?? []) live.set(def.name, def);
    return live;
  }
  function available(
    view: ToolDefinitionView,
    allowed: readonly ToolClass[],
    ctx: AvailabilityCtx,
  ) {
    return visibleTo(view, allowed) && specs.get(view.name)?.available(ctx);
  }
  function inventory(
    ctx?: AvailabilityCtx,
    visible?: readonly ToolClass[],
    projection?: 'sessionTotals',
  ) {
    deps.covered.checkMissing?.();
    const live = liveDefinitions(ctx, projection);
    const allowed = ctx ? visibility(ctx) : TOOL_CLASSES;
    const rows = readRows(deps.db);
    const views = new Map<string, ToolDefinitionView>();
    const pending = [];
    for (const row of rows) {
      const def = live.get(row.name);
      if (!specs.has(row.name) && matches(row, def)) {
        pending.push(dynamicCandidate(row, def));
      } else {
        const view = project(row);
        if (view && (!ctx || projection || available(view, allowed, ctx)))
          views.set(row.name, view);
      }
    }
    dynamicViews(pending, deps.covered, ALWAYS_LOADED_GROUPS, views);
    return entriesFor(rows, views, live, ctx ? allowed : undefined, visible);
  }
  function detail({ view, row, def }: NonNullable<ReturnType<typeof one>>): ToolDefinitionDetail {
    const inputSchema = def?.inputSchema ?? InputSchema.parse(JSON.parse(row.input_schema));
    return { ...view, inputSchema };
  }
  const arrange = (ctx: ExposureCtx) =>
    layout(deps, inventory(ctx, ctx.visible).map(detail), ctx.sessionId, ctx.contextWindow);
  const synced = new Set<AnyToolSpec>();
  const registry: Registry = {
    register(raw) {
      const name = normaliseToolName(raw.name);
      if (specs.has(name)) throw new KodaError('tool.name_conflict', { params: { name } });
      const { offered } = deps;
      const named = name === raw.name ? raw : { ...raw, name };
      const spec = deps.divert?.(named) ?? named;
      specs.set(
        name,
        offered ? { ...spec, available: (ctx) => offered(name, ctx) && spec.available(ctx) } : spec,
      );
    },
    spec: (name) => specs.get(name),
    specs: () => [...specs.values()],
    sync() {
      // Ten owners register their tools one after the other and sync each time (R5500).
      const fresh = [...specs.values()].filter((spec) => !synced.has(spec));
      const result = syncDefinitions(deps, fresh);
      for (const spec of fresh) synced.add(spec);
      return result;
    },
    list: () => inventory().map((e) => e.view),
    overrideSource(name) {
      const entry = one(name);
      if (!entry) throw missing(name);
      if (entry.def) return entry.def;
      return {
        hash: entry.row.definition_hash,
        originRef: entry.row.origin_ref ?? entry.row.name,
        declared: declaredOf(entry.row, specs.get(name)),
        defaults: [],
      };
    },
    discover: (ctx) => inventory(ctx).map((e) => e.view),
    sessionSelection(ctx) {
      const views = inventory(ctx, undefined, 'sessionTotals').map((e) => e.view);
      // Session availability callbacks run only after the caller releases its read snapshot.
      return () =>
        views.filter((view) => view.origin !== 'native' || specs.get(view.name)?.available(ctx));
    },
    view(name, ctx) {
      const entry = one(name, ctx);
      if (!entry) throw missing(name);
      return entry.view;
    },
    detail(name) {
      const entry = one(name);
      if (!entry) throw missing(name);
      return detail(entry);
    },
    dynamic(name, ctx) {
      const entry = one(name, ctx);
      if (!entry?.def || !entry.view.enabled || (ctx && !visibleTo(entry.view, visibility(ctx))))
        return undefined;
      return { ...entry.def, effectiveClasses: entry.view.effectiveClasses };
    },
    effectiveFor(name, declared) {
      const entry = one(name);
      if (!entry) throw missing(name);
      if (entry.def) return sortClasses([...entry.view.effectiveClasses, ...declared]);
      const { override } = coveredValues(entry.row, deps.covered);
      return effectiveClasses({ origin: 'native', declared, override });
    },
    enabled: (name) => one(name)?.view.enabled ?? false,
    exposed(ctx) {
      const { inline, active } = arrange(ctx);
      return { names: inline.map((v) => v.name), deferredActive: active };
    },
    definitionsFor(runId, visible) {
      return registry.contextFor(runId, visible).filter((v) => !v.deferred);
    },
    contextFor(runId, visible, contextWindow = null) {
      const run = z
        .object({ session_id: z.string(), agent_id: z.string() })
        .optional()
        .parse(deps.db.conn.prepare('select session_id, agent_id from runs where id=?').get(runId));
      if (!run) return [];
      const ctx = availability(deps.db, {
        runId,
        agentId: run.agent_id,
        sessionId: run.session_id,
      });
      const { inline, pending } = arrange({ ...ctx, visible, contextWindow });
      return [...inline.map((v) => ({ ...v, onDemand: v.deferred, deferred: false })), ...pending];
    },
    modelDefinitions(ctx) {
      return inventory(ctx, ctx.visible)
        .filter(({ view }) => view.name !== TOOL_SEARCH)
        .map((entry) => {
          const { name, description, inputSchema } = detail(entry);
          return { name, description, inputSchema };
        });
    },
  };
  return registry;
}

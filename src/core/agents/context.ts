import { parseEventPayload, type EventName } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeEntry, ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../db';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../kernel';
import type { FolderDeps } from './folders';
import type {
  AgentBudgets,
  AgentContent,
  AgentConversations,
  AgentCoveredWrites,
  AgentFs,
  AgentSettings,
  FolderTrust,
  IntegrationGrants,
  ModelCatalog,
  RunControl,
  SkillsPort,
} from './ports';
import type { AgentRow, AgentStore } from './store';
import type { ViewDeps } from './view';

/** What every operation of the module shares (built once by `createAgents`). */
export interface AgentsContext extends AgentContent {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  store: AgentStore;
  views: ViewDeps;
  folders: FolderDeps;
  conversations: AgentConversations;
  runs: RunControl;
  budgets: AgentBudgets;
  catalog: ModelCatalog;
  trust: FolderTrust;
  skills: SkillsPort;
  grants: IntegrationGrants;
  settings: AgentSettings;
  fs: AgentFs;
  /** M's covered writes (compose); absent in unit tests (rows stay `unsigned`). */
  covered?: AgentCoveredWrites | undefined;
}

/** Appends a catalogued, persisted domain event (L18 §2.6) inside `tx`. */
export function emit(
  ctx: AgentsContext,
  tx: WriteTx,
  name: EventName,
  principal: Principal,
  payload: Record<string, JsonValue>,
): void {
  const parsed = parseEventPayload(name, payload);
  if (!parsed.success) throw new KodaError('core.internal', { detail: `bad ${name} payload` });
  const entityId = 'agentId' in parsed.data ? String(parsed.data.agentId) : undefined;
  ctx.events.append(tx, {
    name,
    principal,
    payload: parsed.data as Record<string, JsonValue>,
    entityKind: 'agent',
    ...(entityId ? { entityId } : {}),
  });
}

/** Change-feed rows of one agent (L00 §4.6 topics `agents`, `agent:<id>`). */
export function agentChange(id: string, op: ChangeEntry['op'] = 'upsert'): ChangeEntry {
  return { topic: 'agents', entityId: id, op };
}

/** Library changes invalidate the same revision as edits to the agent's disabled names. */
export function disabledSkillRevisions({ clock, feed }: Pick<AgentsContext, 'clock' | 'feed'>) {
  return (tx: WriteTx, ids: readonly string[]) => {
    const change = tx.conn.prepare(
      "UPDATE agents SET rev=rev+1, updated_at=? WHERE id=? AND state!='deleting'",
    );
    const now = clock.now();
    const changed = ids.filter((id) => change.run(now, id).changes);
    if (changed.length)
      feed.append(
        tx,
        changed.map((id) => agentChange(id)),
      );
  };
}

/** The stored agent, or `agent.not_found` (a `deleting` row is not found). */
export function requireAgent(ctx: AgentsContext, id: string): AgentRow {
  const row = ctx.store.get(id);
  if (!row) throw new KodaError('agent.not_found');
  return row;
}

/** Names of the other non-deleting agents (§5.1 uniqueness). */
export function takenNames(ctx: AgentsContext, exceptId?: string): string[] {
  return ctx.store
    .names()
    .filter((n) => n.id !== exceptId)
    .map((n) => n.name);
}

/** True when a SQLite UNIQUE constraint failed (a race on `name_key`). */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}

/** §5.1 workspace limits for one more non-archived agent. */
export function assertRoomForAgents(ctx: AgentsContext, adding = 1): void {
  const { live, total } = ctx.store.counts();
  if (live + adding > 200 || total + adding > 1_000) throw new KodaError('agent.limit_reached');
}

/** Held and queued work can start on the very next scheduler pass after a state change. */
export function assertIdleForArchive(ctx: AgentsContext, id: string): void {
  if (ctx.runs.activeRuns(id) > 0) throw new KodaError('agent.busy');
}

/** §5.11: the lead when it names a non-archived agent. */
export function currentLead(ctx: AgentsContext): string | null {
  const id = ctx.settings.leadAgentId();
  if (!id) return null;
  const row = ctx.store.get(id);
  return row && row.state !== 'archived' ? id : null;
}

/**
 * §5.11 for archive and delete of `row`: refused while it is the lead and another non-archived
 * agent exists; the last one clears the setting in `tx`. A stored lead that names no live agent
 * (an older or hand-edited row) is cleared too, so it can never stand in for a real lead.
 */
export function releaseLead(
  ctx: AgentsContext,
  tx: WriteTx,
  row: AgentRow,
  principal: Principal,
): void {
  const stored = ctx.settings.leadAgentId();
  if (stored !== row.id) {
    if (stored !== null && currentLead(ctx) === null) {
      ctx.settings.setLeadAgentId(tx, null, principal);
    }
    return;
  }
  const others = ctx.store.nonArchived().filter((r) => r.id !== row.id);
  if (others.length > 0) throw new KodaError('agent.is_lead');
  ctx.settings.setLeadAgentId(tx, null, principal);
}

/** §5.11 default: while no lead is set, the agent created now becomes the lead. */
export function claimLeadIfNone(
  ctx: AgentsContext,
  tx: WriteTx,
  agentId: string,
  principal: Principal,
): void {
  if (currentLead(ctx) === null) ctx.settings.setLeadAgentId(tx, agentId, principal);
}

/** Folders of every agent except `exceptId` (§5.5 "inside another agent's folder"). */
export function otherAgentDirs(ctx: AgentsContext, exceptId?: string): string[] {
  return ctx.store
    .dirs()
    .filter((d) => d.agent_id !== exceptId)
    .map((d) => d.path);
}

/** Creates an output folder after commit; a failure is logged and retried at the next boot. */
export function ensureOutputDir(ctx: AgentsContext, path: string, agentId?: string): void {
  try {
    ctx.fs.mkdirp(path);
  } catch (error) {
    ctx.logger.warn('output folder not created', { error });
  }
  if (agentId) ctx.artifacts?.outputChanged?.(agentId);
}

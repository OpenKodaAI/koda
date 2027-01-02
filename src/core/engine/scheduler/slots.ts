import type { HoldReason } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import { OWN_RUNS_SQL } from '../mirror/rows';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';
import { Lending, SlotUse } from './lending';
import { sharedPlaces } from './places';

/**
 * Slot accounting of L06 §5.4: only `running` holds a slot, plus an external runtime's run while
 * `waiting_*` (its CLI turn is still open). Shared by the scheduler and by the transitions that
 * return a waiting run to `running` (rows 9/10, 12b, 16), which hold it when no slot is free.
 */

export interface Slots {
  /** Every running run has the same key here. */
  global: SlotUse;
  agent: SlotUse;
  connection: SlotUse;
  host: SlotUse;
  /** Workers at work, by the conversation they count in (L19 §5.3). */
  conversation: SlotUse;
  lending: Lending;
  writeTarget: Map<string, string>;
  writers: Map<string, string>;
  /** A checkout with the others that share files with it. */
  places(tree: string): string[];
}

type Candidate = Pick<RunRow, 'id' | 'agent_id' | 'provider_connection_id' | 'host_id'>;
type Occupant = Candidate &
  Pick<RunRow, 'status' | 'started_at' | 'interrupted_at' | 'hold_reason'> & {
    target: string | null;
    has_slot: number;
  };

function keepsWriter(row: Occupant): boolean {
  // An interrupted run can be queued again after a different owner has already started.
  if (
    row.interrupted_at !== null ||
    row.status === 'interrupted' ||
    row.hold_reason === 'worktree-busy'
  )
    return false;
  return (
    row.started_at !== null ||
    row.status === 'running' ||
    row.status === 'waiting_input' ||
    row.status === 'waiting_approval'
  );
}

const ALL = 'all';
/** `hosts.concurrency` of a new host (L24b §2.1). */
const DEFAULT_ON_HOST = 2;

export function countSlots(tx: Pick<WriteTx, 'conn'>, excludeRunId?: string): Slots {
  const rows = tx.conn
    .prepare(
      `select r.id, r.agent_id, r.provider_connection_id, r.host_id, r.status, r.started_at,
              r.interrupted_at, r.hold_reason, case when r.permission_mode <> 'plan' then c.worktree_id end as target,
              r.status = 'running' or
              (r.runtime <> 'native' and r.status in ('waiting_approval', 'waiting_input')) as has_slot
         from runs r join conversations c on c.id = r.conversation_id
        where r.status in ${NON_TERMINAL_SQL} and ${OWN_RUNS_SQL} and (has_slot or c.worktree_id is not null)`,
    )
    .all() as Occupant[];
  const slots: Slots = {
    global: new SlotUse(),
    agent: new SlotUse(),
    connection: new SlotUse(),
    host: new SlotUse(),
    conversation: new SlotUse(),
    lending: new Lending(tx),
    writeTarget: new Map(),
    writers: new Map(),
    places: sharedPlaces(tx),
  };
  for (const row of rows) {
    if (row.target) slots.writeTarget.set(row.id, row.target);
    if (row.id === excludeRunId) continue;
    // A native approval releases the model slot. Its continued turn still owns the checkout.
    if (row.target && keepsWriter(row)) slots.writers.set(row.target, row.id);
    if (row.has_slot) take(slots, row);
  }
  for (const id of slots.lending.active()) if (id !== excludeRunId) takeConversation(slots, id);
  return slots;
}

export function take(slots: Slots, row: Candidate) {
  const tree = slots.writeTarget.get(row.id);
  if (tree) slots.writers.set(tree, row.id);
  const { lending } = slots;
  slots.global.take(row.id, ALL, lending.callers(row.id));
  slots.agent.take(row.id, row.agent_id, lending.callersOfAgent(row));
  slots.connection.take(row.id, row.provider_connection_id, lending.callersOnConnection(row));
  if (row.host_id) slots.host.take(row.id, row.host_id, lending.callersOnHost(row));
  takeConversation(slots, row.id);
}

function takeConversation(slots: Slots, id: string) {
  const conversation = slots.lending.conversationOf(id);
  if (conversation) slots.conversation.take(id, conversation, slots.lending.callersAtWork(id));
}

/** The run that writes in this checkout, or in one that shares files with it. */
export function writerOf(slots: Slots, tree: string, except?: string): string | undefined {
  return slots
    .places(tree)
    .map((id) => slots.writers.get(id))
    .find((id) => id !== undefined && id !== except);
}

/** Return the blocking limit before admitting a new run or resuming a waiting one. */
export function limitFull(
  ctx: Pick<EngineCtx, 'agents' | 'settings' | 'limits' | 'git' | 'limitsOfChannels'>,
  slots: Slots,
  row: Candidate,
): HoldReason | null {
  const tree = slots.writeTarget.get(row.id);
  if (tree && (slots.places(tree).some((id) => ctx.git?.busy(id)) || writerOf(slots, tree, row.id)))
    return 'worktree-busy';
  const taskLimit = ctx.agents.get(row.agent_id)?.taskLimit ?? 2;
  const { lending } = slots;
  if (slots.agent.full(row.id, row.agent_id, taskLimit, lending.callersOfAgent(row)))
    return 'agent-busy';
  if (slots.global.full(row.id, ALL, ctx.settings.globalLimit(), lending.callers(row.id)))
    return 'task-limit';
  const conn = row.provider_connection_id;
  const most = ctx.limits.maxConcurrentRuns(conn);
  if (slots.connection.full(row.id, conn, most, lending.callersOnConnection(row)))
    return 'task-limit';
  const host = row.host_id;
  const onHost = host ? (ctx.limits.maxOnHost?.(host) ?? DEFAULT_ON_HOST) : 0;
  if (host && slots.host.full(row.id, host, onHost, lending.callersOnHost(row)))
    return 'task-limit';
  const place = lending.conversationOf(row.id);
  const { activePerConversation } = ctx.limitsOfChannels();
  if (
    place &&
    slots.conversation.full(row.id, place, activePerConversation, lending.callersAtWork(row.id))
  )
    return 'channel-limit';
  return null;
}

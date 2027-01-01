import * as z from 'zod';
import {
  TASK_SOURCE_LIMITS,
  TaskAssigneeMapSchema,
  TaskStateMapSchema,
  type TaskSourceLink,
} from '@koda/contracts/entities/task-sync';
import type { Db, WriteTx } from '../../db';
import { KodaError, toIso } from '../../kernel';
import type { LinkedSource, Transport } from './ports';

/** `task_source_links` (L17 §2.2.1). */

export type LinkState = TaskSourceLink['state'];
export type PauseReason = NonNullable<TaskSourceLink['pausedReason']>;

const Flag = z
  .number()
  .transform((value) => value === 1)
  .pipe(z.boolean());
const json = <T>(schema: z.ZodType<T>) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema);

const RowSchema = z.object({
  id: z.string(),
  source: z.enum(['linear', 'jira']),
  account_id: z.string(),
  scope_id: z.string(),
  scope_name: z.string(),
  transport: z.enum(['api', 'mcp']),
  import_mode: z.enum(['manual', 'auto']),
  filter: z.string(),
  two_way: Flag,
  push_agent_comments: Flag,
  push_agent_text: Flag,
  assign_upstream: Flag,
  state_map: json(TaskStateMapSchema),
  assignee_map: json(TaskAssigneeMapSchema),
  default_assignee_agent_id: z.string().nullable(),
  state: z.enum(['active', 'paused', 'disconnected']),
  paused_reason: z.enum(['user', 'account', 'scope_missing', 'schema', 'import']).nullable(),
  last_synced_at: z.number().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type LinkRow = z.infer<typeof RowSchema>;

/** A map as a caller sends it. Every read of the row checks its ids. */
export interface StateMapInput {
  in: Readonly<Record<string, string>>;
  out: Readonly<Partial<Record<string, string | null>>>;
}

export interface NewLink {
  id: string;
  source: LinkedSource;
  accountId: string;
  scopeId: string;
  scopeName: string;
  transport: Transport;
  importMode: 'manual' | 'auto';
  filter: string;
  stateMap: StateMapInput;
  assigneeMap: Readonly<Record<string, string>>;
  defaultAssignee: string | null;
  now: number;
}

/** The columns a change may name. Flags are written as 0 and 1. */
export type LinkChange = Partial<{
  scope_name: string;
  transport: Transport;
  import_mode: 'manual' | 'auto';
  filter: string;
  two_way: number;
  two_way_ack_at: number;
  push_agent_comments: number;
  push_agent_text: number;
  assign_upstream: number;
  state_map: string;
  assignee_map: string;
  default_assignee_agent_id: string | null;
  state: LinkState;
  paused_reason: PauseReason | null;
  last_synced_at: number;
  updated_at: number;
}>;

export function linkStore({ conn }: Db) {
  const all = conn.prepare('select * from task_source_links order by created_at, id');
  const one = conn.prepare('select * from task_source_links where id = ?');
  const inScope = conn.prepare(
    'select * from task_source_links where source = ? and account_id = ? and scope_id = ?',
  );
  const counts = conn.prepare(
    `select count(*) filter (where state in ('awaiting-user', 'pending', 'sending')) as pending,
            count(*) filter (where state = 'conflict') as conflicts
       from task_sync_outbox where link_id = ?`,
  );
  /** A link that only reads is in step with the last poll of its account. */
  const polled = conn
    .prepare("select last_success_at from sync_jobs where id = 'integration-events:' || ?")
    .pluck();
  const syncedAt = (link: LinkRow) => {
    const at = link.transport === 'api' ? (polled.get(link.account_id) as number | null) : null;
    const known = [link.last_synced_at, link.state === 'active' ? at : null];
    const times = known.flatMap((time) => (time != null && time >= link.created_at ? time : []));
    return times.length > 0 ? Math.max(...times) : null;
  };
  const read = (row: unknown) => (row === undefined ? undefined : RowSchema.parse(row));

  return {
    all: (): LinkRow[] => all.all().map((row) => RowSchema.parse(row)),
    get: (id: string) => read(one.get(id)),
    require(id: string): LinkRow {
      const link = read(one.get(id));
      if (!link) throw new KodaError('rpc.not_found', { detail: 'task source link' });
      return link;
    },
    inScope: (source: LinkedSource, accountId: string, scopeId: string) =>
      read(inScope.get(source, accountId, scopeId)),
    insert(tx: WriteTx, link: NewLink): void {
      const count = tx.conn.prepare('select count(*) from task_source_links').pluck().get();
      if (Number(count) >= TASK_SOURCE_LIMITS.links) throw new KodaError('tasks.source_limit');
      tx.conn
        .prepare(
          `insert into task_source_links (id, source, account_id, scope_kind, scope_id, scope_name,
             transport, import_mode, filter, state_map, assignee_map, default_assignee_agent_id,
             created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          link.id,
          link.source,
          link.accountId,
          link.source === 'linear' ? 'linear-team' : 'jira-project',
          link.scopeId,
          link.scopeName.slice(0, TASK_SOURCE_LIMITS.scopeNameMax),
          link.transport,
          link.importMode,
          link.filter,
          JSON.stringify(link.stateMap),
          JSON.stringify(link.assigneeMap),
          link.defaultAssignee,
          link.now,
          link.now,
        );
    },
    change(tx: WriteTx, id: string, change: LinkChange): void {
      const names = Object.keys(change);
      if (names.length === 0) return;
      tx.conn
        .prepare(
          `update task_source_links set ${names.map((name) => `${name} = ?`).join(', ')} where id = ?`,
        )
        .run(...Object.values(change), id);
    },
    remove(tx: WriteTx, id: string): void {
      tx.conn.prepare('delete from task_source_links where id = ?').run(id);
    },
    view(link: LinkRow): TaskSourceLink {
      const synced = syncedAt(link);
      const { pending, conflicts } = counts.get(link.id) as { pending: number; conflicts: number };
      return {
        id: link.id as TaskSourceLink['id'],
        source: link.source,
        accountId: link.account_id as TaskSourceLink['accountId'],
        scopeKind: link.source === 'linear' ? 'linear-team' : 'jira-project',
        scopeId: link.scope_id,
        scopeName: link.scope_name,
        transport: link.transport,
        importMode: link.import_mode,
        filter: link.filter,
        twoWay: link.two_way,
        pushAgentComments: link.push_agent_comments,
        pushAgentText: link.push_agent_text,
        assignUpstream: link.assign_upstream,
        stateMap: link.state_map,
        assigneeMap: link.assignee_map,
        defaultAssigneeAgentId:
          link.default_assignee_agent_id as TaskSourceLink['defaultAssigneeAgentId'],
        state: link.state,
        ...(link.paused_reason === null ? {} : { pausedReason: link.paused_reason }),
        pendingPushes: pending,
        conflicts,
        lastSyncedAt: synced === null ? null : toIso(synced),
        createdAt: toIso(link.created_at),
        updatedAt: toIso(link.updated_at),
      };
    },
  };
}
export type LinkStore = ReturnType<typeof linkStore>;

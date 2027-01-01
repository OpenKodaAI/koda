import * as z from 'zod';
import type { TaskPush } from '@koda/contracts/entities/task-sync';
import type { Db, WriteTx } from '../../db';
import { feedTask } from './announce';
import { writeRow, type SyncColumns } from './change';
import type { BoardCtx } from './context';
import { requireTask, TASK_COLUMNS, type TaskRow } from './rows';

/** What only the sync with a tracker reads and writes of a task (L17 §5.10). */

/** A comment that was not sent keeps saying so after its outbox row is gone. */
export type PushState = 'koda-only' | 'sent' | 'discarded' | TaskPush['state'];

export interface ExternalReads {
  /** The task of an issue, also when another transport named the same issue in another way. */
  of(source: string, accountId: string, issue: { ref: string; key: string }): TaskRow | undefined;
  ofLink(linkId: string): TaskRow[];
  /** The tasks of a link with a change that found no room in the outbox. */
  unsentOf(linkId: string): TaskRow[];
  /** Imported one by one, without a link. */
  single(source: string, accountId: string): TaskRow[];
  /** Imported once, and the link or the account that brought them is gone. */
  detached(source: string): TaskRow[];
  /** Fields with a change that found no room in the outbox. */
  unsentFields(taskId: string): string[];
  /** The tasks an account brought, with or without a link. */
  ofAccount(accountId: string): TaskRow[];
  /** The labels the tracker knows the task by. */
  labels(taskId: string): string[];
  /** The other labels of the task. */
  ownLabels(taskId: string): string[];
  /** Every label that some task of this account has from the tracker. */
  knownLabels(accountId: string): string[];
  comments(taskId: string): { external_id: string; at: number }[];
  /** Comments that found no room in the outbox. */
  unsentComments(taskId: string): UnsentComment[];
}

export interface UnsentComment {
  id: string;
  at: number;
  text: string;
  push_state: 'pending' | 'awaiting-user';
  actor_kind: 'user' | 'agent' | 'system';
  actor_agent_id: string | null;
}

export interface ExternalWrites {
  /** The task keeps its values. With `forget` it is a task of Koda from now on (§5.10.7). */
  unlink(tx: WriteTx, taskId: string, forget: boolean): void;
  /** From now on these are labels of the tracker too. It has them already. */
  adoptLabels(tx: WriteTx, taskId: string, names: readonly string[]): void;
  event(
    tx: WriteTx,
    eventId: string,
    change: { pushState?: PushState; externalId?: string; text?: string },
  ): void;
  /** What the sync keeps about the task. Nobody compares it with an expected version. */
  remember(tx: WriteTx, taskId: string, columns: SyncColumns): void;
  /** The pushes of the task changed. */
  touched(tx: WriteTx, taskId: string): void;
}

export function externalReads({ conn }: Db): ExternalReads {
  const by = (where: string) => conn.prepare(`select ${TASK_COLUMNS} from tasks t where ${where}`);
  const byRef = by('t.source = ? and t.external_ref = ?');
  const byKey = by('t.external_account_id = ? and t.source = ? and t.external_key = ?');
  const ofLink = by('t.external_link_id = ? order by t.id');
  const single = by('t.external_account_id = ? and t.source = ? and t.external_link_id is null');
  const ofAccount = by('t.external_account_id = ?');
  const detached = by(
    't.source = ? and t.external_account_id is null and t.external_ref is not null order by t.id',
  );
  const unsentFields = conn
    .prepare(
      `select u.key from tasks t, json_each(t.external_hashes, '$.unsent') u
        where t.id = ? and t.external_hashes is not null`,
    )
    .pluck();
  const unsentOf = by(
    "t.external_link_id = ? and json_extract(t.external_hashes, '$.unsent') is not null order by t.id",
  );
  const labels = conn
    .prepare('select name from task_labels where task_id = ? and origin = ? order by name')
    .pluck();
  const known = conn
    .prepare(
      `select distinct l.name from tasks t join task_labels l on l.task_id = t.id
        where t.external_account_id = ? and l.origin = 'upstream'`,
    )
    .pluck();
  const comments = conn.prepare(
    `select external_id, at from task_events
      where task_id = ? and external_id is not null and code = '::comment'`,
  );
  const unsent = conn.prepare(
    `select e.id, e.at, e.text, e.push_state, e.actor_kind, e.actor_agent_id from task_events e
      where e.task_id = ? and e.push_state in ('pending', 'awaiting-user') and not exists (
        select 1 from task_sync_outbox o where o.task_id = e.task_id and o.field = 'comment'
          and json_extract(o.value, '$.eventId') = e.id)
      order by e.at, e.id`,
  );
  return {
    unsentComments: (id) => unsent.all(id) as UnsentComment[],
    of: (source, accountId, { ref, key }) =>
      (byRef.get(source, ref) ?? byKey.get(accountId, source, key)) as TaskRow | undefined,
    ofLink: (id) => ofLink.all(id) as TaskRow[],
    unsentOf: (id) => unsentOf.all(id) as TaskRow[],
    single: (source, accountId) => single.all(accountId, source) as TaskRow[],
    ofAccount: (id) => ofAccount.all(id) as TaskRow[],
    detached: (source) => detached.all(source) as TaskRow[],
    unsentFields: (id) => unsentFields.all(id) as string[],
    labels: (id) => labels.all(id, 'upstream') as string[],
    ownLabels: (id) => labels.all(id, 'koda') as string[],
    knownLabels: (id) => known.all(id) as string[],
    comments: (id) => comments.all(id) as { external_id: string; at: number }[],
  };
}

function scopeIn(hashes: string | null): string | null {
  const parsed = z.object({ scope: z.string() }).safeParse(JSON.parse(hashes ?? 'null'));
  return parsed.success ? parsed.data.scope : null;
}

export function externalWrites(ctx: BoardCtx): ExternalWrites {
  return {
    unlink(tx, taskId, forget) {
      const { version, external_hashes: hashes } = requireTask(tx, taskId);
      const scope = scopeIn(hashes);
      writeRow(tx, taskId, {
        external_link_id: null,
        external_account_id: null,
        // Where the issue was: a later link of the same team or project takes the task back.
        external_hashes: forget || scope === null ? null : JSON.stringify({ scope }),
        external_field_times: null,
        external_state_id: null,
        external_assignee: null,
        ...(forget ? { source: 'koda', external_ref: null } : {}),
        version: version + 1,
        updated_at: ctx.clock.now(),
      });
      feedTask(ctx, tx, taskId);
    },
    adoptLabels(tx, taskId, names) {
      const adopt = tx.conn.prepare(
        "update task_labels set origin = 'upstream' where task_id = ? and name = ?",
      );
      for (const name of names) adopt.run(taskId, name);
    },
    remember(tx, taskId, columns) {
      writeRow(tx, taskId, { ...columns });
      feedTask(ctx, tx, taskId);
    },
    touched: (tx, taskId) => feedTask(ctx, tx, taskId),
    event(tx, eventId, { pushState, externalId, text }) {
      const taskId = tx.conn
        .prepare(
          `update task_events set push_state = coalesce(?, push_state),
             external_id = coalesce(?, external_id), text = coalesce(?, text) where id = ? returning task_id`,
        )
        .pluck()
        .get(pushState ?? null, externalId ?? null, text ?? null, eventId);
      if (typeof taskId === 'string') feedTask(ctx, tx, taskId);
    },
  };
}

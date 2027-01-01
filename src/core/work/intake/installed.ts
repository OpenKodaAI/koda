import type { WriteTx } from '../../db';
import type { EventTrigger } from '../automations';
import type { Position } from './hand-over';
import type { Interests } from './interest';
import { scopedField } from './match';
import type { Notes } from './notes';
import type { EventIntakeDeps, EventResource } from './ports';
import { KEPT } from './store';

/** What an install brings to the intake of its host, and what it takes home (L18 §5.13.3, R82). */

/** A webhook that a vendor posts to this host. The desktop registered it and made its token. */
export interface InstalledReceiver extends EventResource {
  token: string;
  scheme: string;
  secretRef: string | null;
}

export type TakenEvent = { source: string; accountId: string; at: number } & (
  | { form: 'key'; dedupKey: string }
  /** The count in the key means nothing at the desktop, so it gets what changed. */
  | { form: 'value'; itemId: string; field: string; value: unknown }
);

export interface InstalledIntake {
  /** Those of all installs together. The ones that no install names any more go away. */
  receivers(tx: WriteTx, wanted: readonly InstalledReceiver[]): void;
  /** Events that the triggers of this host decided about, newest first, and where it reads on. */
  taken(trigger: EventTrigger, limit: number): { handled: TakenEvent[]; cursors: Position[] };
}

interface KeyRow {
  key: string;
  at: number;
  id: string | null;
  payload: string | null;
}

export function createInstalledIntake(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'ids' | 'payloads'> & {
    interests: Pick<Interests, 'targetsOf'>;
    notes: Notes;
    /** The last event that the triggers looked at, and those among the earlier ones that wait. */
    decided(): { through: number; waiting: readonly string[] };
    positionOf(resource: EventResource): Position;
    changed(): void;
  },
): InstalledIntake {
  const { clock, notes } = deps;
  const { conn } = deps.db;
  const keys = conn.prepare<[string, string, number, number, number], KeyRow>(
    `select k.dedup_key as key, k.seen_at as at, e.id, e.payload
       from event_keys k left join events e on e.id = k.event_id
      where k.source = ? and k.account_id = ? and k.seen_at > ? and k.dedup_key not glob 'dlv:*'
        and (e.seq is null or e.seq <= ?)
      order by k.seen_at desc limit ?`,
  );
  const installed = conn.prepare<[], { id: string; token: string }>(
    "select id, token from event_subscriptions where receiver = 'desktop' and registration = 'manual'",
  );

  function valueOf({ key, payload }: KeyRow) {
    const field = scopedField(key);
    if (field === null || payload === null) return undefined;
    const { payloadBlobId } = JSON.parse(payload) as { payloadBlobId?: string };
    const stored = payloadBlobId === undefined ? undefined : deps.payloads.read(payloadBlobId);
    const { resource, fields } = (stored ?? {}) as {
      resource?: { id?: unknown };
      fields?: Record<string, unknown>;
    };
    return typeof resource?.id === 'string' && fields
      ? { itemId: resource.id, field, value: fields[field] }
      : undefined;
  }

  return {
    receivers(tx, wanted) {
      const tokens = new Set(wanted.map(({ token }) => token));
      for (const { id, token } of installed.all())
        if (notes.get(id).installed && !tokens.has(token)) {
          notes.drop(tx, id);
          tx.conn.prepare('delete from event_subscriptions where id = ?').run(id);
        }
      const now = clock.now();
      for (const { source, accountId, resource, token, scheme, secretRef } of wanted) {
        const row = tx.conn
          .prepare(
            `insert into event_subscriptions (id, source, account_id, resource, receiver, token,
               secret_ref, scheme, registration, state, reachability, created_at)
             values (?, ?, ?, ?, 'desktop', ?, ?, ?, 'manual', 'verified', 'host', ?)
             on conflict (source, account_id, resource, receiver) do update set
               token = excluded.token, secret_ref = excluded.secret_ref, scheme = excluded.scheme
             returning id`,
          )
          .pluck()
          .get(
            ...[deps.ids.next('evs'), source, accountId, resource],
            ...[token, secretRef, scheme, now],
          ) as string;
        if (!notes.get(row).installed) notes.patch(tx, row, { installed: true });
      }
      tx.afterCommit(deps.changed);
    },

    taken(trigger, limit) {
      const targets = deps.interests.targetsOf(trigger) ?? [];
      const accounts = new Map(targets.map((at) => [`${at.source}:${at.accountId}`, at]));
      const { through, waiting } = deps.decided();
      const open = new Set(waiting);
      const handled = [...accounts.values()].flatMap(({ source, accountId }) =>
        keys
          .all(source, accountId, clock.now() - KEPT.keys, through, limit)
          .flatMap((row): TakenEvent[] => {
            if (row.id !== null && open.has(row.id)) return [];
            const base = { source, accountId, at: row.at };
            if (scopedField(row.key) === null) return [{ form: 'key', ...base, dedupKey: row.key }];
            const value = valueOf(row);
            return value ? [{ form: 'value', ...base, ...value }] : [];
          }),
      );
      return { handled: handled.slice(0, limit), cursors: targets.map(deps.positionOf) };
    },
  };
}

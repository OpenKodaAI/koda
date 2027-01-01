import { EffortLevelSchema, ModelIdSchema } from '@koda/contracts/entities/model';
import type { ModelDefaults, Role } from '@koda/contracts/entities/model';
import { parseEventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';

/** The one `model_defaults` row (L04 §2.9), read and written by model-policy only. */

interface DefaultsRow {
  chat_model_id: string | null;
  coding_model_id: string | null;
  fast_model_id: string | null;
  title_model_id: string | null;
  fallback_model_id: string | null;
  fallback_enabled: number;
  fallback_allow_crossing: number;
  effort: string;
}

export type DefaultsColumn = keyof DefaultsRow;

export const ROLE_COLUMN = {
  chat: 'chat_model_id',
  coding: 'coding_model_id',
  fast: 'fast_model_id',
  title: 'title_model_id',
} as const satisfies Record<Role, DefaultsColumn>;

const COLUMNS =
  'chat_model_id, coding_model_id, fast_model_id, title_model_id, fallback_model_id, ' +
  'fallback_enabled, fallback_allow_crossing, effort';

/** A stored id that is not a model id reads as unset (the row has no FK, §2.9). */
const modelId = (value: string | null): string | null =>
  ModelIdSchema.safeParse(value).success ? value : null;

export interface DefaultsStore {
  read(): ModelDefaults;
  /**
   * Writes the given columns with `rev + 1` and appends the `providers` feed row; returns its seq.
   * Columns equal to the stored value are not a change; with none left, nothing is written and
   * `undefined` is returned.
   */
  write(
    tx: WriteTx,
    set: Partial<Record<DefaultsColumn, string | number | null>>,
  ): number | undefined;
  /** Appends the persisted `provider.defaults_changed` (L04 §3) inside `tx`. */
  roleChanged(
    tx: WriteTx,
    principal: Principal,
    change: { role: Role; fromModelId: string | null; toModelId: string | null },
  ): void;
}

export function createDefaultsStore(deps: {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  /** The stored crossing consent verifies now (adv-m3 tools #2); absent: trusted as stored. */
  crossingConsent?: () => boolean;
}): DefaultsStore {
  const { db, feed, events, clock } = deps;
  const select = db.conn.prepare(`select ${COLUMNS} from model_defaults where id = 1`);
  const raw = () => {
    const row = select.get() as DefaultsRow | undefined;
    if (!row) deps.crossingConsent?.(); // Also checks for a deleted signed singleton.
    return row;
  };
  return {
    read() {
      const row = raw();
      if (!row)
        return {
          chat: null,
          coding: null,
          fast: null,
          title: null,
          fallback: { modelId: null, enabled: true, allowCrossing: false },
          effort: 'medium',
        };
      return {
        chat: modelId(row.chat_model_id),
        coding: modelId(row.coding_model_id),
        fast: modelId(row.fast_model_id),
        title: modelId(row.title_model_id),
        fallback: {
          modelId: modelId(row.fallback_model_id),
          enabled: row.fallback_enabled === 1,
          allowCrossing: row.fallback_allow_crossing === 1 && (deps.crossingConsent?.() ?? true),
        },
        effort: EffortLevelSchema.catch('medium').parse(row.effort),
      };
    },
    write(tx, set) {
      const row = raw();
      if (!row) throw new KodaError('db.conflict', { detail: 'model defaults awaiting repair' });
      const changed = (Object.keys(set) as DefaultsColumn[]).filter(
        (column) => set[column] !== undefined && set[column] !== row[column],
      );
      if (changed.length === 0) return undefined;
      const assignments = changed.map((column) => `${column} = ?`).join(', ');
      tx.conn
        .prepare(
          `update model_defaults set ${assignments}, rev = rev + 1, updated_at = ? where id = 1`,
        )
        .run(...changed.map((column) => set[column] ?? null), clock.now());
      return feed.append(tx, [{ topic: 'providers', entityId: 'defaults', op: 'upsert' }]);
    },
    roleChanged(tx, principal, change) {
      const parsed = parseEventPayload('provider.defaults_changed', change);
      if (!parsed.success) {
        throw new KodaError('core.internal', {
          detail: 'invalid provider.defaults_changed payload',
        });
      }
      events.append(tx, {
        name: 'provider.defaults_changed',
        principal,
        payload: parsed.data as Record<string, JsonValue>,
        entityKind: 'model_defaults',
        entityId: change.role,
      });
    },
  };
}

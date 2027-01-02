import { GuardrailLimitsSchema, type GuardrailLimits } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import type { ChangeFeed, Db, WriteTx } from '../../db';
import { KodaError, isKodaError, type Clock, type DomainBus } from '../../kernel';
import {
  createNarrowings,
  type CoveredTicket,
  type CoveredWrites,
  type VaultGate,
} from '../kill-switch/covered';

/**
 * `guardrails.limits.*` and `guardrails.approvalExpiry.*` (L09 §2.5): the settings rows that
 * `guardrails.setLimits` writes (L26 policy `S`). They are covered rows (L03 §5.14): a write is
 * signed through M's ticket; while the vault is not `unlocked` a lowering goes to the overlay
 * (`narrower` = lower for every one of them) and a raise fails `vault.locked`.
 */

export const LIMIT_KEYS = {
  attendedMinutes: 'guardrails.approvalExpiry.attendedMinutes',
  unattendedMinutes: 'guardrails.approvalExpiry.unattendedMinutes',
  remoteCallMinutes: 'guardrails.approvalExpiry.remoteCallMinutes',
  unattendedWallMinutes: 'guardrails.limits.unattendedWallMinutes',
  identicalCalls: 'guardrails.limits.identicalCalls',
  repeatedCallResults: 'guardrails.limits.repeatedCallResults',
  consecutiveFailures: 'guardrails.limits.consecutiveFailures',
} as const satisfies Record<keyof GuardrailLimits, keyof typeof SETTINGS_REGISTRY>;

type LimitField = keyof GuardrailLimits;
const FIELDS = Object.keys(LIMIT_KEYS) as LimitField[];
const SETTINGS_TABLE = 'settings';

/**
 * `settings.value` holds JSON text, and the registry of covered rows (L03 §5.14) signs and narrows
 * that text. A MAC over the number itself never verified: every limit that a person changed was
 * reported at the next start as changed outside Koda (R5840).
 */
const stored = (value: number): string => JSON.stringify(value);

/** A lowering made while locked; an older one was written as the number itself. */
function lowered(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

export interface LimitSettingsDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  bus: DomainBus;
  covered: CoveredWrites;
  vault: VaultGate;
  /**
   * The kernel's settings read, verified by M for `guardrails.*` (L03 §5.14, adv-m3 tools #2): a
   * row changed in the database after the load is not honoured. Absent: the row as stored.
   */
  read?: (key: string) => unknown;
}

export interface LimitSettings {
  get(): GuardrailLimits;
  set(
    input: { [K in keyof GuardrailLimits]?: number | undefined },
    p: Principal,
  ): Promise<{ value: GuardrailLimits; changeSeq: number }>;
}

export function createLimitSettings(deps: LimitSettingsDeps): LimitSettings {
  const narrowings = createNarrowings(deps.db);
  const read = deps.db.conn.prepare('select value from settings where key = ?').pluck();

  const current = (field: LimitField): number => {
    const def = SETTINGS_REGISTRY[LIMIT_KEYS[field]];
    let value: unknown;
    if (deps.read) {
      value = deps.read(LIMIT_KEYS[field]);
    } else {
      const raw = read.get(LIMIT_KEYS[field]) as string | undefined;
      try {
        value = raw === undefined ? undefined : (JSON.parse(raw) as unknown);
      } catch {
        value = undefined;
      }
    }
    const parsed = def.schema.safeParse(value);
    if (parsed.success) return parsed.data;
    // Every limit key has a plain `{ value }` default (L09 §2.5); the narrowest value otherwise.
    return 'value' in def.default ? def.default.value : 0;
  };
  const get = (): GuardrailLimits => {
    const out = {} as Record<LimitField, number>;
    for (const field of FIELDS) {
      let value = current(field);
      for (const n of narrowings.of(SETTINGS_TABLE, LIMIT_KEYS[field])) {
        value = Math.min(value, lowered(n.value) ?? value);
      }
      out[field] = value;
    }
    return GuardrailLimitsSchema.parse(out);
  };

  /** A locked vault shows the stricter of row and default: a row above `value` comes back later. */
  const isHidden = (field: LimitField, value: number) =>
    (lowered(read.get(LIMIT_KEYS[field])) ?? value) > value;

  const write = (
    changes: [LimitField, number][],
    p: Principal,
    sign: ((field: LimitField, value: number, tx: WriteTx) => string) | null,
  ): number => {
    const now = deps.clock.now();
    const changeSeq = deps.db.write((tx) => {
      for (const [field, value] of changes) {
        const key = LIMIT_KEYS[field];
        if (sign) {
          tx.conn
            .prepare(
              `insert into settings (key, value, updated_at, updated_by, mac) values (?, ?, ?, ?, ?)
               on conflict (key) do update set value = excluded.value,
                 updated_at = excluded.updated_at, updated_by = excluded.updated_by,
                 mac = excluded.mac`,
            )
            .run(key, stored(value), now, p, sign(field, value, tx));
          narrowings.clear(tx, SETTINGS_TABLE, key);
        } else {
          narrowings.add(tx, {
            tbl: SETTINGS_TABLE,
            rowKey: key,
            col: 'value',
            value: stored(value),
            at: now,
            by: p,
          });
        }
      }
      return deps.feed.append(tx, [
        ...changes.map(([field]) => ({
          topic: 'settings',
          entityId: LIMIT_KEYS[field],
          op: 'upsert' as const,
        })),
        { topic: 'guardrails', entityId: null, op: 'invalidate' },
      ]);
    });
    for (const [field] of changes) {
      deps.bus.emit('settings.changed', {
        key: LIMIT_KEYS[field],
        scope: 'workspace',
        principal: p,
      });
    }
    return changeSeq;
  };

  return {
    get,
    async set(input, p) {
      const now = get();
      const changes: [LimitField, number][] = [];
      for (const field of FIELDS) {
        const value = input[field];
        if (value === undefined || (value === now[field] && !isHidden(field, value))) continue;
        const def = SETTINGS_REGISTRY[LIMIT_KEYS[field]];
        if (!def.schema.safeParse(value).success) {
          throw new KodaError('limit.out_of_range', { params: { field } });
        }
        changes.push([field, value]);
      }
      if (changes.length === 0) return { value: now, changeSeq: deps.feed.head() };
      let ticket: CoveredTicket | null = null;
      if (deps.vault.unlocked()) {
        try {
          ticket = await deps.covered.prepare(
            changes.map(([field]) => ({
              table: SETTINGS_TABLE,
              key: LIMIT_KEYS[field],
              op: 'update',
            })),
          );
        } catch (error) {
          if (!(isKodaError(error) && error.code === 'vault.locked')) throw error;
        }
      }
      if (!ticket && changes.some(([field, value]) => value > now[field])) {
        throw new KodaError('vault.locked');
      }
      const signed = ticket;
      const changeSeq = write(
        changes,
        p,
        signed
          ? (field, value, tx) =>
              signed.sign(
                SETTINGS_TABLE,
                LIMIT_KEYS[field],
                { key: LIMIT_KEYS[field], value: stored(value) },
                tx,
              )
          : null,
      );
      return { value: get(), changeSeq };
    },
  };
}

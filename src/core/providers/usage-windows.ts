import type { UsageWindowView } from '@koda/contracts/entities/provider';
import type { WriteTx } from '../db';
import { toIso } from '../kernel';
import { samePeriod } from '../usage';
import { emitAfterCommit, emitStored, providersChange, type ProvidersContext } from './context';
import { FARTHEST_RESET_MS } from './cooldowns';
import type { OpenRouterKeyInfo } from './ports';
import * as z from 'zod';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import type { CredentialRow, CrdId, WindowRow } from './store';
import { windowView } from './views';

/**
 * Usage windows (L04 §2.7, §4.3, §5.11). M2 has one source: OpenRouter's `credits` window from
 * `GET /api/v1/key` (`provider-api`), polled every 15 min while connected and on "Refresh". `used`
 * is clamped to 0–1 and is never written as 0 unless the source reported 0; no report → no row.
 */

export const CREDITS = 'credits';
const DAY = 86_400_000;
/** How long the peak of a past period is kept (§2.7). */
const HISTORY_MS = 180 * DAY;

/**
 * When an OpenRouter limit resets (`daily`/`weekly`/`monthly`, UTC boundaries; `m2-verify`):
 * the next midnight, Monday or first of the month after `now`.
 */
export function nextReset(period: 'daily' | 'weekly' | 'monthly', now: number): number {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (period === 'daily') return midnight + DAY;
  if (period === 'weekly') {
    const toMonday = (8 - d.getUTCDay()) % 7 || 7;
    return midnight + toMonday * DAY;
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/** Closes a period (§4.3 reset): history row from `peak_used`, then the window is `unknown`. */
function resetWindow(ctx: ProvidersContext, tx: WriteTx, row: WindowRow): void {
  if (row.peak_used !== null && row.resets_at !== null) {
    tx.conn
      .prepare(
        `insert or ignore into usage_window_history (credential_id, window_key, window_end, peak_used)
         values (?, ?, ?, ?)`,
      )
      .run(row.credential_id, row.window_key, row.resets_at, row.peak_used);
    tx.conn
      .prepare('delete from usage_window_history where window_end < ?')
      .run(ctx.clock.now() - HISTORY_MS);
  }
  tx.conn
    .prepare(
      `update usage_windows set used = null, peak_used = null, resets_at = null
       where credential_id = ? and window_key = ?`,
    )
    .run(row.credential_id, row.window_key);
  emitAfterCommit(ctx, tx, 'usage_window.reset', {
    credentialId: row.credential_id,
    windowKey: row.window_key,
    peakUsed: row.peak_used,
  });
}

/**
 * Applies one `/api/v1/key` answer: a key without a limit or a reset period has no window (the
 * row, if any, is removed); otherwise one `credits` window with `used = usage / limit`.
 */
export function applyOpenRouterKey(
  ctx: ProvidersContext,
  credentialId: CrdId,
  info: OpenRouterKeyInfo,
): void {
  const cred = ctx.store.credential(credentialId);
  if (!cred) return;
  const now = ctx.clock.now();
  const windowed = info.limit !== null && info.limit > 0 && info.limitReset !== null;
  ctx.db.write((tx) => {
    const old = ctx.store.windows(credentialId).find((w) => w.window_key === CREDITS);
    if (!windowed || info.limit === null || info.limitReset === null) {
      if (!old) return;
      tx.conn
        .prepare('delete from usage_windows where credential_id = ? and window_key = ?')
        .run(credentialId, CREDITS);
      publish(ctx, cred.connection_id);
      return;
    }
    const used = Math.min(1, Math.max(0, info.usage / info.limit));
    const resetsAt = nextReset(info.limitReset, now);
    applyWindow(ctx, tx, cred, old, {
      key: CREDITS,
      label: 'Credits',
      source: 'provider-api',
      used,
      resetsAt,
    });
    publish(ctx, cred.connection_id);
  });
}
function applyWindow(
  ctx: ProvidersContext,
  tx: WriteTx,
  cred: CredentialRow,
  old: WindowRow | undefined,
  report: {
    key: string;
    label: string;
    used: number;
    resetsAt: number | null;
    source: WindowRow['source'];
  },
) {
  const credentialId = cred.id;
  const { key, label, used, resetsAt, source } = report;
  const same = old !== undefined && samePeriod(old.resets_at, resetsAt);
  // A report whose reset is later than the stored one starts a new period (§4.3).
  if (!same && old && old.resets_at !== null && resetsAt !== null && resetsAt > old.resets_at)
    resetWindow(ctx, tx, old);
  const peak = same && old.peak_used !== null ? Math.max(old.peak_used, used) : used;
  tx.conn
    .prepare(
      `insert into usage_windows (credential_id, window_key, label, used, peak_used, resets_at,
           source, observed_at) values (?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (credential_id, window_key) do update set used = excluded.used,
           peak_used = excluded.peak_used, resets_at = excluded.resets_at,
           source = excluded.source, observed_at = excluded.observed_at`,
    )
    .run(credentialId, key, label, used, peak, resetsAt, source, ctx.clock.now());
  emitAfterCommit(ctx, tx, 'usage_window.updated', {
    credentialId,
    windowKey: key,
    used,
    resetsAt: resetsAt === null ? null : toIso(resetsAt),
  });
  const wasFull = same && old.used !== null && old.used >= 1;
  if (used >= 1 && !wasFull) {
    emitStored(
      ctx,
      tx,
      'usage.limit_reached',
      'system',
      {
        providerId: cred.connection_id,
        credentialId,
        windowKey: key,
        ...(resetsAt === null ? {} : { resetsAt: toIso(resetsAt) }),
      },
      { kind: 'provider', id: cred.connection_id },
    );
  }
}

export type CliWindows = Extract<RuntimeEvent, { type: 'rate_limit.reported' }>['windows'];
const reports = z
  .array(
    z.strictObject({
      key: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/),
      used: z.number().min(0).max(100),
      resetsAt: z.iso.datetime({ offset: true }).nullable(),
    }),
  )
  .max(16);
export function cliUsage(ctx: ProvidersContext, id: string, windows: CliWindows) {
  const cred = ctx.store.credential(id);
  if (cred?.kind !== 'cli') return;
  const parsed = reports.safeParse(windows);
  if (!parsed.success || !parsed.data.length) return;
  const source = cred.runtime === 'codex' ? 'cli-request' : 'cli-event';
  // One that is further away than any plan has is not known (R5756), whoever stored it.
  const near = (at: number | null | undefined) =>
    at != null && at <= ctx.clock.now() + FARTHEST_RESET_MS ? at : null;
  ctx.db.write((tx) => {
    for (const window of parsed.data) {
      const old = ctx.store.windows(id).find((w) => w.window_key === window.key);
      const resetsAt = near(window.resetsAt === null ? null : Date.parse(window.resetsAt));
      const stored = near(old?.resets_at);
      // A period that ended, or one before the stored period.
      if (
        resetsAt !== null &&
        (resetsAt <= ctx.clock.now() ||
          (stored !== null && resetsAt < stored && !samePeriod(stored, resetsAt)))
      )
        continue;
      applyWindow(ctx, tx, cred, old, {
        key: window.key,
        label: window.key,
        used: window.used / 100,
        resetsAt,
        source,
      });
    }
    publish(ctx, cred.connection_id);
  });
}

/** Windows whose `resets_at` has passed are reset (§4.3; at boot and on a timer). */
export function resetDue(ctx: ProvidersContext): void {
  const now = ctx.clock.now();
  const due = ctx.store.allWindows().filter((w) => w.resets_at !== null && w.resets_at <= now);
  if (due.length === 0) return;
  ctx.db.write((tx) => {
    for (const row of due) resetWindow(ctx, tx, row);
  });
  for (const id of new Set(due.map((w) => ctx.store.credential(w.credential_id)?.connection_id))) {
    if (id) publish(ctx, id);
  }
}

/** The current windows of a credential as views. */
export function windowsOf(ctx: ProvidersContext, credentialId: string): UsageWindowView[] {
  const now = ctx.clock.now();
  return ctx.store.windows(credentialId).map((w) => windowView(w, now));
}

// -------------------------------------------------------------------------------------------
// Coalescing: usage-window updates publish at most one `providers` change per second (L04 §8).

const COALESCE_MS = 1_000;
const lastPublish = new WeakMap<ProvidersContext, { at: number; pending: Set<string> | null }>();

function publish(ctx: ProvidersContext, connectionId: string): void {
  const state = lastPublish.get(ctx) ?? { at: -Infinity, pending: null };
  lastPublish.set(ctx, state);
  const now = ctx.clock.now();
  if (state.pending) {
    state.pending.add(connectionId);
    return;
  }
  const flush = (ids: readonly string[]) => {
    state.at = ctx.clock.now();
    ctx.db.write((tx) =>
      ctx.feed.append(
        tx,
        ids.map((id) => providersChange(id)),
      ),
    );
  };
  if (now - state.at >= COALESCE_MS) {
    // Inside the caller's transaction a nested `write` is not allowed: defer to after it.
    ctx.db.whenIdle(() => flush([connectionId]));
    state.at = now;
    return;
  }
  state.pending = new Set([connectionId]);
  ctx.clock.setTimer(COALESCE_MS - (now - state.at), () => {
    const ids = [...(state.pending ?? [])];
    state.pending = null;
    // The Core can be closed by now, and this timer belongs to nobody who would stop it.
    if (ctx.db.conn.open) flush(ids);
  });
}

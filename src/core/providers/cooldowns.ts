import { toIso } from '../kernel';
import { emitStored, type ProvidersContext } from './context';

/** The longest window of a plan is a month. A provider that names a later reset is wrong (R5756). */
export const FARTHEST_RESET_MS = 32 * 86_400_000;

/**
 * A provider may give a reset without reporting a usage fraction. Preserve the routing hint
 * separately from reported windows and their histories (L04 §5.9). The connection is part of
 * the model id. A different credential or model remains eligible.
 */
export function createCooldowns(ctx: ProvidersContext) {
  const active = new Map<string, number>();
  const lookup = ctx.db.conn
    .prepare(
      `select resets_at from usage_windows where credential_id = ? and window_key = ? and source='none'`,
    )
    .pluck();
  const key = (credentialId: string, modelId: string) => credentialId + '/' + modelId;
  const window = (modelId: string) => 'retry:' + modelId;
  function until(modelId: string, credentialId: string): number | null {
    const id = key(credentialId, modelId);
    const at =
      active.get(id) ?? (lookup.get(credentialId, window(modelId)) as number | null | undefined);
    const now = ctx.clock.now();
    if (at == null || at <= now || at > now + FARTHEST_RESET_MS) {
      active.delete(id);
      return null;
    }
    active.set(id, at);
    return at;
  }

  function note(
    modelId: string,
    credentialId: string,
    resetAt: number | null,
    usageLimit: boolean,
  ) {
    const cred = ctx.store.credential(credentialId);
    if (!cred || (resetAt === null && !usageLimit)) return;
    const now = ctx.clock.now();
    ctx.db.write((tx) => {
      if (resetAt !== null && resetAt > now && resetAt <= now + FARTHEST_RESET_MS) {
        const at = Math.max(resetAt, until(modelId, credentialId) ?? resetAt);
        tx.conn
          .prepare(
            "delete from usage_windows where source='none' and window_key glob 'retry:*' and resets_at <= ?",
          )
          .run(now);
        tx.conn
          .prepare(
            `insert into usage_windows(credential_id,window_key,label,resets_at,source,observed_at)
          values(?,?,'retry',?,'none',?) on conflict(credential_id,window_key) do update
          set resets_at=excluded.resets_at,observed_at=excluded.observed_at where source='none'`,
          )
          .run(credentialId, window(modelId), at, now);
        tx.afterCommit(() => {
          for (const [id, expiry] of active) if (expiry <= now) active.delete(id);
          active.set(key(credentialId, modelId), at);
        });
      }
      if (usageLimit)
        emitStored(
          ctx,
          tx,
          'usage.limit_reached',
          'system',
          {
            providerId: cred.connection_id,
            credentialId,
            ...(resetAt === null ? {} : { resetsAt: toIso(resetAt) }),
          },
          { kind: 'provider', id: cred.connection_id },
        );
    });
  }
  return { until, note };
}

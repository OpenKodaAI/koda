import type { Principal } from '@koda/contracts/principal';
import { settingDef } from '@koda/contracts/settings';
import { KodaError } from '../kernel';
import type { WriteTx } from '../db';
import type { SettingsContext } from './context';
import { dropFromReview } from './review-store';
import { notifyChange } from './writes';

const KEY = 'workspace.leadAgentId';

/**
 * L10 §5.11: the workspace lead, written by the agents module inside its own transaction (create,
 * archive, delete). Registry-validated like `settings.set`; `null` (the default) deletes the row.
 * `settings.changed` goes out after the caller's commit.
 */
export function setLeadAgentId(
  ctx: SettingsContext,
  tx: WriteTx,
  agentId: string | null,
  principal: Principal,
): void {
  const parsed = settingDef(KEY)?.schema.safeParse(agentId);
  if (!parsed?.success) {
    throw new KodaError('settings.invalid_value', { params: { key: KEY } });
  }
  if (agentId === null) ctx.store.deleteWorkspace(tx, KEY);
  else ctx.store.putWorkspace(tx, KEY, agentId, principal);
  dropFromReview(tx, ctx.meta, [KEY]);
  ctx.feed.append(tx, [{ topic: 'settings', entityId: KEY, op: 'upsert' }]);
  tx.afterCommit(() => notifyChange(ctx, { key: KEY, scope: 'workspace', principal }));
}

import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { Caller } from '../registry';
import type { AutonomyDeps } from './ports';
import type { SentRows } from './sent';
import type { AutonomyViews } from './views';

/**
 * Gives up a host that nobody reaches (L24b §5.23). What can be ended is ended where it was given
 * out, and the rest is listed, before this computer forgets how to get there.
 */

/** A vendor that does not answer stays owed. The person does not wait for it. */
const VENDOR_MS = 10_000;

export function createAbandon(
  deps: AutonomyDeps,
  { views, sent }: { views: AutonomyViews; sent: SentRows },
) {
  const { db, clock, rows, vault } = deps;

  /** At the vendor, whether the host answers or not (L16 §5.11). */
  async function revoke(hostId: string, signal?: AbortSignal) {
    const revoked: { grantId: string; ok: boolean }[] = [];
    for (const { grantId, kind } of deps.grants.of(hostId)) {
      const late = new AbortController();
      const cancel = clock.setTimer(VENDOR_MS, () => late.abort());
      const until = signal ? AbortSignal.any([signal, late.signal]) : late.signal;
      try {
        const ok = await deps.grants.revoke(grantId, until);
        if (kind === 'oauth-grant') revoked.push({ grantId, ok });
      } finally {
        cancel();
      }
    }
    return revoked;
  }

  return {
    revoke,
    async abandon(id: string, { principal, signal }: Caller) {
      const row = rows.get(id);
      const view = views.owed(row, true);
      // Somebody can still talk to it, or it owes nothing: then there is nothing to give up.
      if (
        row.kind === 'local' ||
        deps.cores.current(id) ||
        !(views.leaving(row) || views.isOwed(view) || deps.astray?.(id))
      )
        throw new KodaError('host.abandon_unneeded');
      const revoked = await revoke(id, signal);
      const known = new Set(deps.grants.of(id).map(({ grantId }) => grantId));
      const manual = [
        ...view.vaultRefs
          .filter(({ kind }) => kind !== 'integration')
          .map(({ ref, kind, rotateUrl }) => ({ ref, kind, ...(rotateUrl ? { rotateUrl } : {}) })),
        ...view.oauthGrants
          .filter(({ grantId }) => known.has(grantId))
          .map(({ grantId, manualUrl }) => ({
            ...{ ref: `integration:${grantId}`, kind: 'integration' },
            ...(manualUrl ? { rotateUrl: manualUrl } : {}),
          })),
      ];
      db.write((tx) => {
        const now = clock.now();
        deps.installs.settle(tx, id);
        vault.forget(tx, id);
        sent.set(tx, id, null);
        deps.room?.off(tx, id);
        rows.update(tx, id, {
          ...{ abandoned_at: now, archived_at: row.archived_at ?? now, cleanup_pending: false },
          ...{ autonomy: 'off', autonomy_device_path: false, boot_service: 'none' },
        });
        deps.giveUp(tx, rows.get(id));
        publishEvent(
          deps,
          tx,
          'host.abandoned',
          principal,
          { hostId: row.id, revoked: revoked.filter(({ ok }) => ok).length, manual: manual.length },
          { entityKind: 'host', entityId: id },
        );
        deps.feed.append(tx, [{ topic: 'hosts', entityId: id, op: 'upsert' }]);
      });
      deps.dropLink(id);
      return { revoked, manual };
    },
  };
}

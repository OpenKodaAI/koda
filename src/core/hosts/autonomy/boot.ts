import { createHash } from 'node:crypto';
import type { HostAutonomyStatus } from '@koda/contracts/views/hosts';
import { publishEvent } from '../../db';
import { canonicalJson, isKodaError } from '../../kernel';
import { adminCommand, adminUndo, bootPlan, type BootPlace, type BootState } from '../install/boot';
import type { CoreSession } from '../link/ports';
import type { HostRow } from '../registry';
import type { AutonomyDeps } from './ports';
import type { SentRows } from './sent';

/**
 * The Core of a host that starts with it (L24b §5.33.5). Koda writes down that it is about to put
 * the service there before it does, so a link that breaks in the middle leaves nothing behind that
 * nobody remembers.
 */

export interface BootAccess {
  /** What the service needs to know of the host. Undefined while it is not connected. */
  place(hostId: string): Promise<BootPlace | undefined>;
  install(hostId: string, place: BootPlace, signal: AbortSignal): Promise<BootState>;
  remove(hostId: string, signal: AbortSignal): Promise<void>;
}

export function createBoot(deps: AutonomyDeps, { sent }: { sent: SentRows }) {
  const { db, rows, logger } = deps;
  /** Once per start of this computer it is put right again, whatever happened to it there. */
  const looked = new Set<string>();

  const wants = (row: HostRow) => row.autonomy === 'on' && row.boot_service !== 'none';

  function became(hostId: string, state: HostRow['boot_service']): void {
    db.write((tx) => {
      const row = rows.get(hostId);
      if (row.boot_service === state) return;
      rows.update(tx, hostId, { boot_service: state });
      publishEvent(
        deps,
        tx,
        'host.autonomy_changed',
        'system',
        { hostId: row.id, enabled: row.autonomy === 'on', bootService: state },
        { entityKind: 'host', entityId: hostId },
      );
      deps.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]);
    });
  }
  const remember = (hostId: string, boot: NonNullable<ReturnType<typeof sent.get>>['boot']) =>
    db.write((tx) => {
      const { boot: _before, ...rest } = sent.get(hostId) ?? { at: 0, digest: '' };
      sent.set(tx, hostId, boot ? { ...rest, boot } : rest);
      deps.feed.append(tx, [{ topic: 'hosts', entityId: hostId, op: 'upsert' }]);
    });

  async function install(boot: BootAccess, hostId: string, signal: AbortSignal): Promise<void> {
    const row = rows.get(hostId);
    const place = await boot.place(hostId);
    if (!place) return;
    const digest = createHash('sha256')
      .update(canonicalJson(bootPlan(place) ?? {}))
      .digest('hex');
    const known = sent.get(hostId)?.boot;
    const same = known?.digest === digest && row.boot_service === 'installed';
    if (same && looked.has(hostId)) return;
    // What failed waits for the person, who sees the step.
    if (row.boot_service === 'failed') return;
    remember(hostId, { ...known, digest });
    try {
      const { startsAt, user } = await boot.install(hostId, place, signal);
      // On a Mac only an administrator can put it where it starts without a login.
      const admin =
        known?.admin === true ||
        startsAt === 'login' ||
        (place.os === 'darwin' && startsAt === 'boot');
      remember(hostId, { digest, startsAt, user, os: place.os, ...(admin ? { admin } : {}) });
      looked.add(hostId);
      // The person may have changed it while the host worked. The next turn is about that.
      if (wants(rows.get(hostId))) became(hostId, 'installed');
    } catch (error) {
      if (!isKodaError(error) || error.code !== 'host.boot_service_failed') throw error;
      const step = String(error.messageRef.params?.['step'] ?? 'failed');
      logger.warn('a host does not start Koda by itself', { hostId, step });
      // What an administrator did there is still done.
      const { admin, os, user } = known ?? {};
      remember(hostId, { digest, failedStep: step, ...(admin ? { admin, os, user } : {}) });
      became(hostId, 'failed');
    }
  }

  return {
    /** What takes back the command of an administrator, when one may have been used. */
    undo({ id, namespace }: HostRow): string | undefined {
      const { admin, os, user } = sent.get(id)?.boot ?? {};
      if (!admin || !os || !user) return undefined;
      return adminUndo({ os, namespace }, user) ?? undefined;
    },
    /** Puts the service there, or takes it back. True when nothing of it is owed any more. */
    async settle({ hostId, signal }: Pick<CoreSession, 'hostId' | 'signal'>): Promise<boolean> {
      const { boot } = deps;
      if (!boot) return true;
      if (wants(rows.get(hostId))) {
        await install(boot, hostId, signal);
        return true;
      }
      if (!sent.get(hostId)?.boot) return true;
      try {
        await boot.remove(hostId, signal);
      } catch (error) {
        if (!isKodaError(error) || error.code === 'host.offline' || signal.aborted) throw error;
        logger.warn('the boot service of a host is still there', { hostId, error });
        return false;
      }
      looked.delete(hostId);
      remember(hostId, undefined);
      became(hostId, 'none');
      return true;
    },
    /** What is written there, before and after it is. */
    async view(hostId: string): Promise<HostAutonomyStatus['boot']> {
      const place = await deps.boot?.place(hostId);
      const plan = place && bootPlan(place);
      if (!place || !plan) return undefined;
      const { startsAt = null, user, failedStep = null } = sent.get(hostId)?.boot ?? {};
      return {
        ...plan,
        startsAt,
        adminCommand: startsAt === 'login' && user ? adminCommand(place, user) : null,
        failedStep,
      };
    },
  };
}
export type Boot = ReturnType<typeof createBoot>;

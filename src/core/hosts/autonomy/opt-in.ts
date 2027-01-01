import { AUTONOMY_ACK_VERSION, ORPHAN_ACK_VERSION } from '@koda/contracts/entities/hosts';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { Caller, HostRow } from '../registry';
import type { AutonomyDeps } from './ports';
import type { SentRows } from './sent';
import { shareLeft } from './shares';

/** The statements that a person agrees to, and what they choose with them (L24b §5.33.1). */

export interface AutonomyInput {
  id: string;
  enabled: boolean;
  ackVersion?: number | undefined;
  bootService?: boolean | undefined;
  webhookBase?: string | null | undefined;
  maxOfflineDays?: number | null | undefined;
  orphanDays?: number | null | undefined;
  orphanAckVersion?: number | undefined;
  envelopePct?: number | undefined;
  devicePath?: boolean | undefined;
}

const given = <T>(value: T | undefined, before: T): T => (value === undefined ? before : value);

export function createOptIn(deps: AutonomyDeps, { sent }: { sent: SentRows }) {
  const { db, clock, rows } = deps;

  function check(row: HostRow, input: AutonomyInput): void {
    // A host that is archived is on its way out, and only that is left to do there.
    if (row.archived_at !== null || row.kind === 'local') throw new KodaError('host.not_found');
    if (!input.enabled) return;
    if (row.mode !== 'remote-core' || row.core_version === null)
      throw new KodaError('host.autonomy_requires_core');
    const agreed = row.autonomy === 'on' && row.autonomy_ack_version === AUTONOMY_ACK_VERSION;
    if (!agreed && input.ackVersion !== AUTONOMY_ACK_VERSION)
      throw new KodaError('host.autonomy_ack_required');
    // Never has a statement of its own, unless it already holds and nobody touches it.
    const never = given(input.orphanDays, row.autonomy_orphan_days) === null;
    const already = agreed && row.autonomy_orphan_days === null;
    if (never && !already && input.orphanAckVersion !== ORPHAN_ACK_VERSION)
      throw new KodaError('host.autonomy_ack_required');
    // One that holds already is not refused for another change.
    const pct = given(input.envelopePct, row.autonomy_envelope_pct);
    if (row.autonomy === 'on' && pct <= row.autonomy_envelope_pct) return;
    const left = shareLeft(rows.all(), row.id, (id) => sent.get(id) !== undefined);
    if (pct > left)
      throw new KodaError('rpc.invalid_input', { params: { field: 'envelopePct', max: left } });
  }

  return {
    check,
    save(row: HostRow, input: AutonomyInput, { principal }: Pick<Caller, 'principal'>): void {
      const { id } = row;
      const on = input.enabled;
      const boot = given(input.bootService, row.boot_service !== 'none');
      const bootService = on
        ? !boot
          ? ('none' as const)
          : row.boot_service === 'installed'
            ? ('installed' as const)
            : ('requested' as const)
        : row.boot_service;
      const devicePath = on && given(input.devicePath, row.autonomy_device_path);
      db.write((tx) => {
        rows.update(tx, id, {
          ...{ autonomy: on ? 'on' : 'off', boot_service: bootService },
          autonomy_device_path: devicePath,
          ...(on
            ? {
                autonomy_ack_version: AUTONOMY_ACK_VERSION,
                autonomy_acked_at:
                  input.ackVersion === undefined ? row.autonomy_acked_at : clock.now(),
                autonomy_webhook_base: given(input.webhookBase, row.autonomy_webhook_base),
                autonomy_max_offline_days: given(
                  input.maxOfflineDays,
                  row.autonomy_max_offline_days,
                ),
                autonomy_orphan_days: given(input.orphanDays, row.autonomy_orphan_days),
                autonomy_envelope_pct: given(input.envelopePct, row.autonomy_envelope_pct),
              }
            : {}),
        });
        if (!on) deps.installs.removeAll(tx, id, 'autonomy-off');
        if (!devicePath && row.autonomy_device_path) deps.room?.off(tx, id);
        if ((row.autonomy === 'on') !== on || row.boot_service !== bootService)
          publishEvent(
            deps,
            tx,
            'host.autonomy_changed',
            principal,
            { hostId: id, enabled: on, bootService },
            { entityKind: 'host', entityId: id },
          );
        deps.feed.append(tx, [{ topic: 'hosts', entityId: id, op: 'upsert' }]);
      });
    },
  };
}

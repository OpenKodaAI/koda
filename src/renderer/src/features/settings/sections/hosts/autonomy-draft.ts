import type { HostDetailView, InputOf } from '@/services';
import { HOST_DAYS } from '@/services/limits';
import { changedFields } from '@/shared/lib/edits';

/** What a person writes in the dialog of "Run on its own", before it is a command (L24b §5.33.1). */

export interface AutonomyDraft {
  /** Days, as text. Kept when "until I change it" is on, so taking that back shows it again. */
  lease: string;
  leaseOpen: boolean;
  orphan: string;
  orphanNever: boolean;
  envelope: string;
  webhookBase: string;
  devicePath: boolean;
  /** Koda starts together with the host. */
  bootService: boolean;
}
export type AutonomyField = 'lease' | 'orphan' | 'envelope' | 'webhookBase';
const LIMITS = {
  lease: HOST_DAYS.maxOfflineDays,
  orphan: HOST_DAYS.orphanDays,
  envelope: 100,
} as const;
export const autonomyLimits = LIMITS;
const USUAL_DAYS = 30;

export const draftOf = (host: HostDetailView): AutonomyDraft => ({
  lease: String(host.maxOfflineDays ?? USUAL_DAYS),
  leaseOpen: host.maxOfflineDays === null,
  orphan: String(host.orphanDays ?? USUAL_DAYS),
  orphanNever: host.orphanDays === null,
  envelope: String(host.envelopePct),
  webhookBase: host.webhookBase ?? '',
  devicePath: host.devicePath,
  bootService: (host.autonomy?.bootService ?? 'none') !== 'none',
});

const within = (text: string, max: number) =>
  /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= max;

/** The most that the host can get. What it has already is never too much (L24b §5.33.7). */
export const shareMax = (host: HostDetailView, leftPct: number | undefined): number =>
  Math.max(leftPct ?? LIMITS.envelope, host.autonomy?.enabled ? host.envelopePct : 0);

export function draftErrors(
  draft: AutonomyDraft,
  share: number = LIMITS.envelope,
): AutonomyField[] {
  const errors: AutonomyField[] = [];
  if (!draft.leaseOpen && !within(draft.lease, LIMITS.lease)) errors.push('lease');
  if (!draft.orphanNever && !within(draft.orphan, LIMITS.orphan)) errors.push('orphan');
  if (!within(draft.envelope, share)) errors.push('envelope');
  const base = draft.webhookBase.trim();
  if (base !== '' && !(base.startsWith('https://') && URL.canParse(base)))
    errors.push('webhookBase');
  return errors;
}

type Command = Omit<InputOf<'hosts.setAutonomy'>, 'id'>;

/** `opened` for a host that runs on its own already: then only what changed is sent (R5448). */
export function toCommand(draft: AutonomyDraft, opened?: AutonomyDraft): Command {
  const now = fieldsOf(draft);
  return { enabled: true, ...(opened ? changedFields(fieldsOf(opened), now) : now) };
}

function fieldsOf(draft: AutonomyDraft): Omit<Command, 'enabled'> {
  return {
    maxOfflineDays: draft.leaseOpen ? null : Number(draft.lease),
    orphanDays: draft.orphanNever ? null : Number(draft.orphan),
    envelopePct: Number(draft.envelope),
    webhookBase: draft.webhookBase.trim() || null,
    devicePath: draft.devicePath,
    bootService: draft.bootService,
  };
}

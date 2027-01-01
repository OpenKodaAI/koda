import { PausedReasonSchema } from '@koda/contracts/entities/automations';
import type { InstallContentV1 } from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import type { InstalledAutomation, InstalledFacts } from '../../work/automations';
import type { InstalledReceiver } from '../../work/intake';
import { seed, takenBy } from './intake';
import type { Desired, HostInstallsDeps, Observed } from './ports';
import type { InstallRow, InstallRows } from './rows';

/** One install of a reconcile, in one transaction (L24b §5.33.4, §4.8). */

export interface Applied {
  observed: Observed;
  needsTemplate: boolean;
}

/** What this Core can store of a reason. The words of the desktop stay in `link_installs`. */
const reasonOf = (reason: string | null) => PausedReasonSchema.safeParse(reason).data ?? 'user';

export function automationOf({ spec }: InstallContentV1, handoffAfter: number | null) {
  return {
    ...{ id: spec.automationId, agentId: spec.agentId ?? '', name: spec.name.slice(0, 80) },
    ...{ prompt: spec.prompt, trigger: spec.trigger, maxRunSeconds: spec.maxRunSeconds },
    ...{ maxRunsPerHour: spec.maxRunsPerHour, skipIfUnchanged: spec.skipIfUnchanged },
    ...{ precheck: spec.precheck ?? null, author: spec.authorKind, chainDepth: spec.chainDepth },
    ...{ originModeCap: spec.originModeCap ?? null, handoffAfter },
    webhookSecretRef: spec.webhook?.secretRef ?? null,
  } satisfies InstalledAutomation;
}

export const receiversOf = ({ trigger }: Pick<InstallContentV1, 'trigger'>): InstalledReceiver[] =>
  trigger.receivers.map(({ secretRef, ...receiver }) => ({
    ...receiver,
    secretRef: secretRef ?? null,
  }));

export function createApply(
  deps: Pick<HostInstallsDeps, 'db' | 'clock' | 'account' | 'agent' | 'autonomy' | 'targets'>,
  rows: InstallRows,
) {
  const { clock } = deps;

  /** Why it does not fire, in the words of L24b §5.33.4. */
  function pausedReason(row: InstallRow, facts: InstalledFacts | undefined): string | undefined {
    if (row.desired === 'paused') return row.desired_reason ?? 'user';
    // Its own pause for failures is the desktop's to adopt, also while the lease is over.
    if (facts?.enabled === false) return facts.pausedReason ?? 'user';
    return deps.autonomy.stopOf(row.automation_id);
  }

  function report(id: string, ahead: number): Observed {
    const row = rows.install(id);
    if (!row)
      return { installId: id as Observed['installId'], generationApplied: 0, state: 'unknown' };
    const facts = deps.targets().automations.facts(row.automation_id);
    const paused = pausedReason(row, facts);
    return {
      ...{ installId: id as Observed['installId'], generationApplied: row.generation },
      ...{ state: paused === undefined ? 'active' : 'paused', rev: row.rev },
      ...(paused === undefined ? {} : { pausedReason: paused }),
      leaseUntil: row.lease_until === null ? null : row.lease_until + ahead,
      ...(facts?.lastScheduledAt == null ? {} : { lastScheduledAt: facts.lastScheduledAt }),
      ...(facts?.nextRunAt == null ? {} : { nextRunAt: facts.nextRunAt }),
      ...(facts ? { consecutiveFailures: facts.failures } : {}),
      ...(facts?.webhookToken ? { webhookPath: `/hooks/${facts.webhookToken}` } : {}),
    };
  }

  /** Stops it for good. What it handled is written with the stop, so nothing falls in between. */
  function remove(tx: WriteTx, id: string, generation: number): void {
    const row = rows.install(id);
    if (!row) return;
    const targets = deps.targets();
    const now = clock.now();
    const { automation_id: automationId } = row;
    const automation = targets.automations.row(automationId);
    const intake = automation
      ? takenBy(targets, automation, now)
      : nothing(automationId, row.applied_at);
    rows.bury(
      tx,
      {
        ...{ install_id: id, automation_id: automationId, generation, intake },
        last_scheduled_at: intake.lastScheduledAt,
      },
      now,
    );
    rows.write(tx, {
      ...row,
      generation,
      desired: 'removed',
      desired_reason: null,
      applied_at: now,
    });
    targets.automations.turnOff(tx, automationId, 'user');
  }

  function removed(tx: WriteTx, want: Desired): Observed {
    const { installId, automationId, generation } = want;
    const known = rows.tombstone(installId) !== undefined || rows.install(installId) !== undefined;
    if (rows.install(installId)?.desired !== 'removed') remove(tx, installId, generation);
    // It never came. The id is used up all the same, so an install that is late finds that.
    if (!known) {
      const intake = nothing(automationId, null);
      const row = { install_id: installId, automation_id: automationId, generation, intake };
      rows.bury(tx, { ...row, last_scheduled_at: null }, clock.now());
      return { installId, generationApplied: generation, state: 'unknown' };
    }
    const tomb = rows.tombstone(installId);
    return {
      ...{ installId, generationApplied: Math.max(generation, tomb?.generation ?? 0) },
      state: 'removed',
      ...(rows.isOpen(automationId) ? { running: true as const } : {}),
      ...(tomb?.last_scheduled_at == null ? {} : { lastScheduledAt: tomb.last_scheduled_at }),
      ...(tomb ? { intake: tomb.intake } : {}),
    };
  }

  function wanted(
    tx: WriteTx,
    want: Desired,
    content: InstallContentV1 | undefined,
    ahead: number,
  ): Applied {
    const { installId, automationId, generation, desired, rev, templateSha256 } = want;
    const tomb = rows.tombstone(installId);
    if (tomb) {
      const observed = {
        installId,
        generationApplied: tomb.generation,
        state: 'tombstoned' as const,
      };
      return { observed: { ...observed, intake: tomb.intake }, needsTemplate: false };
    }
    const before = rows.install(installId);
    const leaseUntil = want.leaseUntil === null ? null : want.leaseUntil - ahead;
    const same = before?.template_sha256 === templateSha256 && before.rev === rev;
    if (before && generation <= before.generation) {
      // An older order says nothing about the lease either.
      if (generation === before.generation) rows.lease(tx, installId, leaseUntil);
      return { observed: report(installId, ahead), needsTemplate: false };
    }
    const reason = want.reason ?? null;
    if (!same && !content) {
      if (before) rows.lease(tx, installId, leaseUntil);
      // The pause does not wait for a new version. The rest of the order does.
      if (before && desired === 'paused')
        deps.targets().automations.turnOff(tx, automationId, reasonOf(reason));
      return { observed: report(installId, ahead), needsTemplate: true };
    }
    const now = clock.now();
    // First, because whether it may fire is read from here.
    rows.write(tx, {
      ...{ install_id: installId, automation_id: automationId, generation, desired, rev },
      ...{ desired_reason: desired === 'paused' ? (reason ?? 'user') : null, applied_at: now },
      ...{ template_sha256: templateSha256, lease_until: leaseUntil },
      resume_after: want.resumeAfter ?? now,
    });
    if (content && !same) place(tx, installId, content, ahead);
    const { automations } = deps.targets();
    if (desired === 'paused') automations.turnOff(tx, automationId, reasonOf(reason));
    else automations.turnOn(tx, automationId, before ? undefined : want.resumeAfter);
    if (!before) begin(tx, installId, automationId, { now, ahead });
    return { observed: report(installId, ahead), needsTemplate: false };
  }

  function place(tx: WriteTx, installId: string, content: InstallContentV1, ahead: number): void {
    const { account, ...trigger } = content.trigger;
    deps.agent(tx, content.template);
    if (account) deps.account(tx, account, trigger);
    const after = rows.put(installId)?.handoff?.after ?? null;
    const here = after === null ? null : after - ahead;
    deps.targets().automations.place(tx, automationOf(content, here));
  }

  function begin(
    tx: WriteTx,
    installId: string,
    automationId: string,
    clocks: { now: number; ahead: number },
  ): void {
    const targets = deps.targets();
    const given = rows.put(installId)?.intake;
    const row = targets.automations.row(automationId);
    if (given && row) seed(targets, tx, row, given, clocks);
    rows.intakeUsed(tx, installId);
  }

  return {
    remove,
    report,
    one: (tx: WriteTx, want: Desired, content: InstallContentV1 | undefined, ahead: number) =>
      want.desired === 'removed'
        ? { observed: removed(tx, want), needsTemplate: false }
        : wanted(tx, want, content, ahead),
  };
}
export type Apply = ReturnType<typeof createApply>;

const nothing = (automationId: string, firedThrough: number | null) => ({
  ...{ automationId: automationId as `aut_${string}`, lastScheduledAt: null },
  ...{ handled: [], cursors: [], firedThrough },
});

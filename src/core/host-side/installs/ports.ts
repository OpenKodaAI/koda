import type { InstallTriggerV1 } from '@koda/contracts/link/automations';
import type { BundleAccount, RunTemplateV1 } from '@koda/contracts/link/run-bundle';
import type { Db, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';
import type { Blobs } from '../../storage';
import type { HandOver, InstalledAutomations, RunRow } from '../../work/automations';
import type { EventHandOver, InstalledIntake } from '../../work/intake';
import type { AutomationRun } from '@koda/contracts/entities/automation-runs';
import type { ObservedStop } from '../autonomy';
import type { HostlinkServices } from '../link';

/** The automations that a desktop installed on this host (L24b §4.8, §5.33.4). */

export type InstallServices = Required<NonNullable<HostlinkServices['automations']>>;
export type ReconcileInput = Parameters<InstallServices['reconcile']>[0];
export type Desired = ReconcileInput['desired'][number];
export type Observed = Awaited<ReturnType<InstallServices['reconcile']>>['observed'][number];
export type TemplateInput = Parameters<InstallServices['putTemplate']>[0];

/** The two halves of an automation's own Core that an install writes into. */
export interface InstallTargets {
  automations: InstalledAutomations;
  handOver: Pick<HandOver, 'deliveries' | 'reserve'>;
  intake: InstalledIntake & Pick<EventHandOver, 'adopt'>;
  runView(row: RunRow): AutomationRun;
  /** Run now and test, also while it is paused. */
  byHand(
    automationId: string,
    cause: 'manual' | 'test',
    /** In the transaction that queues the run. */
    bind: (tx: WriteTx, automationRunId: string) => void,
  ): Promise<string>;
}

export interface HostInstallsDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  blobs: Pick<Blobs, 'put' | 'addRef' | 'removeRef' | 'info' | 'pathOf'>;
  /** Late: the automations start after the link. */
  targets(): InstallTargets;
  /** The account of a trigger and what is read with it, without giving it to the agent. */
  account(
    tx: WriteTx,
    account: BundleAccount,
    trigger: Pick<InstallTriggerV1, 'api' | 'repositories'>,
  ): void;
  /** The agent of a template, when no run brought it yet. */
  agent(tx: WriteTx, template: RunTemplateV1): void;
  autonomy: {
    stopOf(automationId: string): ObservedStop | undefined;
    /** The desktop is here again: before the installs are changed. */
    returned(): void;
    /** Leases and credentials are new: after they were changed. */
    reconciled(): void;
  };
  /** `link_dedupe`. */
  replies: {
    of(id: string): string | undefined;
    keep(tx: WriteTx, id: string, runId: string): void;
  };
}

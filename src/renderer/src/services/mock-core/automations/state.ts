import type { Automation, HostInstall } from '@koda/contracts/entities/automations';
import type { AutomationRun } from '@koda/contracts/entities/automation-runs';
import type { EventSubscription } from '@koda/contracts/entities/event-sources';
import { fail, type MockKernel } from '../kernel';
import { nextTimes } from './cron';

/** A definition as the mock stores it. What is derived (next run, runs, address) is not here. */
export interface StoredAutomation extends Omit<
  Automation,
  'runs' | 'nextRunAt' | 'runsOnHost' | 'hostInstall' | 'eventDelivery'
> {
  owner: 'workspace' | 'agent';
  /** The random part of the address, and the secret of its webhook. */
  token: string | null;
  secret: string | null;
  /** Newest first. */
  runs: StoredRun[];
  conversationId?: `cnv_${string}`;
  /** The copy that a host keeps, and the name both sides have for it. */
  install?: HostInstall;
  installId?: string;
}

/** A run that a simulated run of the mock plays reads its state from there until it ends. */
export interface StoredRun extends AutomationRun {
  live?: boolean;
}

export type StoredSubscription = Omit<EventSubscription, 'usedBy'> & {
  secret: 'koda' | 'vendor' | 'account';
  hasSecret: boolean;
};

export const TERMINAL: ReadonlySet<AutomationRun['status']> = new Set([
  'success',
  'failed',
  'skipped',
  'cancelled',
]);

/** Automations, routines and event subscriptions of the mock Core (L18 §2). */
export class MockAutomations {
  readonly rows = new Map<string, StoredAutomation>();
  readonly subscriptions = new Map<string, StoredSubscription>();

  constructor(private readonly kernel: MockKernel) {}

  get(id: string): StoredAutomation {
    return this.rows.get(id) ?? fail('rpc.not_found', id);
  }

  /** Workspace automations, newest first. */
  workspace(): StoredAutomation[] {
    return [...this.rows.values()]
      .filter((row) => row.owner === 'workspace')
      .reverse()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The routines of an agent in the order they were written. */
  routines(agentId: string): StoredAutomation[] {
    return [...this.rows.values()]
      .filter((row) => row.owner === 'agent' && row.agentId === agentId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  put(row: StoredAutomation): number {
    this.rows.set(row.id, row);
    return this.kernel.change('automations', row.id);
  }

  edit(row: StoredAutomation, changes: Partial<StoredAutomation>): number {
    Object.assign(row, changes, { updatedAt: this.kernel.iso() });
    return this.kernel.change('automations', row.id);
  }

  remove(id: string): number {
    this.rows.delete(id);
    return this.kernel.change('automations', id, 'delete');
  }

  pause(row: StoredAutomation, reason: NonNullable<Automation['pausedReason']>): number {
    return this.edit(row, { enabled: false, pausedReason: reason });
  }

  next(row: StoredAutomation, count: number): string[] {
    const { trigger } = row;
    return trigger.kind === 'schedule'
      ? nextTimes(trigger.cron, trigger.tz, this.kernel.now(), count)
      : [];
  }

  run(runId: string) {
    for (const row of this.rows.values()) {
      const run = row.runs.find((candidate) => candidate.id === runId);
      if (run) return { row, run };
    }
    return fail('rpc.not_found', runId);
  }
}

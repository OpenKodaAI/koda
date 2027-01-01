import type { Approval } from '@koda/contracts/entities/approval';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import type { TaskPush } from '@koda/contracts/entities/task-sync';
import type { TaskRow } from '../work/rows';
import { ago } from '../../../mocks/time';
import { demoDeferred, type MockDeferred } from './deferred';
import { demoInbox, type DecisionText } from './demo';
import { heldSince } from './pushes';

/**
 * The part of the mock inbox that is not derived from runs, approvals and tasks: the items of the
 * demo, and what the person did with any item.
 */
export class MockInbox {
  readonly items: InboxItem[];
  readonly approvals: Approval[];
  readonly deferred: MockDeferred[];
  /** What a demo request asks, by approval: a real one is worded from its tool (L25 §5.2). */
  readonly texts: ReadonlyMap<string, DecisionText>;
  readonly read = new Map<string, boolean>();
  readonly snoozes = new Map<string, number>();
  /** Tasks whose held changes were all decided, with the time of the newest of them. */
  readonly settled = new Map<TaskRow, string>();

  constructor(demo: boolean) {
    const seed = demo ? demoInbox() : { items: [], approvals: [], texts: new Map() };
    this.items = seed.items;
    this.approvals = seed.approvals;
    this.texts = seed.texts;
    this.deferred = demo ? demoDeferred(ago) : [];
    for (const item of this.items) this.read.set(item.id, item.read);
  }

  settle(row: TaskRow, pushes: readonly TaskPush[]): void {
    this.settled.set(row, heldSince(pushes));
  }
}

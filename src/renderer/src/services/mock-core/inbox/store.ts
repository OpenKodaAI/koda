import type { Approval } from '@koda/contracts/entities/approval';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import { ago } from '../../../mocks/time';
import { demoDeferred, type MockDeferred } from './deferred';
import { demoInbox, type DecisionText } from './demo';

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
  /** Items that the person took out of the inbox (`inbox.clear`). */
  readonly cleared = new Set<string>();

  constructor(demo: boolean) {
    const seed = demo ? demoInbox() : { items: [], approvals: [], texts: new Map() };
    this.items = seed.items;
    this.approvals = seed.approvals;
    this.texts = seed.texts;
    this.deferred = demo ? demoDeferred(ago) : [];
    for (const item of this.items) this.read.set(item.id, item.read);
  }
}

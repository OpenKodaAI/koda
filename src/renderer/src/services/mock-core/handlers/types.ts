import type { MockFeed } from '../feed';
import type { MockKernel } from '../kernel';
import type { MockSimulator } from '../simulator';
import type { MockState } from '../state';

/** What a mock handler can reach. */
export interface MockContext {
  clientId: string;
  kernel: MockKernel;
  state: MockState;
  feed: MockFeed;
  /** Sessions, runs, approvals, live facts and status of M3 (L30 §5.2 simulator). */
  sim: MockSimulator;
  signal?: AbortSignal;
}

/** One procedure of the mock Core: a value, a promise, or an async iterator (streams). */
export type MockHandler = (input: Record<string, unknown>, ctx: MockContext) => unknown;

export type MockHandlers = Record<string, MockHandler>;

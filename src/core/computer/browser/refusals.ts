import type { BlockedDocument } from './ports';
import { hostOf } from './document-guard';

/**
 * What the listener of one context refused, in order. A refusal can arrive before the browser tells
 * of the redirect that led to it, so the two are compared when someone asks.
 */
export interface Refusals {
  add(endpoint: string): void;
  /** The place in the order of refusals, taken when a navigation starts. */
  mark(): number;
  since(endpoint: string, mark: number): BlockedDocument | null;
}

const KEPT = 500;

export function createRefusals(): Refusals {
  const last = new Map<string, number>();
  let count = 0;
  return {
    add(endpoint) {
      count += 1;
      last.delete(endpoint);
      last.set(endpoint, count);
      const oldest = last.keys().next().value;
      if (last.size > KEPT && oldest !== undefined) last.delete(oldest);
    },
    mark: () => count,
    since: (endpoint, mark) =>
      (last.get(endpoint) ?? 0) > mark ? { host: hostOf(endpoint) } : null,
  };
}

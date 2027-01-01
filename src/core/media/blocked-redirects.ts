import type { Clock } from '../kernel';
import { imageKey } from './image-cache';

const CAPACITY = 128;
const TTL_MS = 30_000;
const MAX_HOST_LENGTH = 253;

interface Attempt {
  host: string | null;
  expiresAt: number;
}

/**
 * An <img> error hides the response headers. Keep only the denied hop of the latest attempt
 * for that exact source URL. Older requests can finish late, so each gets a separate record.
 */
export function createBlockedRedirects(clock: Clock) {
  const attempts = new Map<string, Attempt>();
  return {
    begin(url: string) {
      const key = imageKey(url);
      const current: Attempt = { host: null, expiresAt: 0 };
      attempts.delete(key);
      attempts.set(key, current);
      if (attempts.size > CAPACITY) {
        const oldest = attempts.keys().next();
        if (!oldest.done) attempts.delete(oldest.value);
      }
      return (host: string) => {
        if (!host || host.length > MAX_HOST_LENGTH) return;
        current.host = host;
        current.expiresAt = clock.now() + TTL_MS;
      };
    },
    lookup(url: string): string | null {
      const current = attempts.get(imageKey(url));
      return current && current.expiresAt > clock.now() ? current.host : null;
    },
  };
}

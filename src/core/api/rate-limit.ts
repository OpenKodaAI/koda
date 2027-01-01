import { principalKind } from '@koda/contracts/principal';
import { createTokenBucket, type Clock, type TokenRate } from '../kernel';
import type { RateLimiter } from './ports';

/** L01 §5.10: 200 calls/s with a burst of 400 per client. Remote limits are L24's (M10). */
export const LOCAL_RATE = { perSecond: 200, burst: 400 } as const;

export function createRateLimiter(clock: Clock, rate: TokenRate = LOCAL_RATE): RateLimiter {
  const take = createTokenBucket(clock, rate);
  return {
    take(principal, clientId) {
      if (principalKind(principal) === 'system') return null;
      return take(`${principal}\u0000${clientId}`);
    },
  };
}

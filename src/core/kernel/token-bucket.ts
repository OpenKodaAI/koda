import type { Clock } from './clock';

interface Bucket {
  tokens: number;
  at: number;
}

export interface TokenRate {
  perSecond: number;
  burst: number;
}

/** Return null on admission, otherwise the delay until the next token. */
export function createTokenBucket(clock: Clock, rate: TokenRate) {
  const buckets = new Map<string, Bucket>();
  const msPerToken = 1_000 / rate.perSecond;
  const balance = (bucket: Bucket, at: number) =>
    Math.min(rate.burst, bucket.tokens + Math.max(0, at - bucket.at) / msPerToken);
  return (key: string): number | null => {
    const now = clock.now();
    const bucket = buckets.get(key) ?? { tokens: rate.burst, at: now };
    bucket.tokens = balance(bucket, now);
    bucket.at = Math.max(bucket.at, now);
    buckets.set(key, bucket);
    if (bucket.tokens < 1) return Math.max(1, Math.ceil((1 - bucket.tokens) * msPerToken));
    bucket.tokens -= 1;
    if (buckets.size > 1_024) {
      for (const [id, other] of buckets) if (balance(other, now) >= rate.burst) buckets.delete(id);
    }
    return null;
  };
}

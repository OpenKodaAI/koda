import { KodaError } from '../../kernel';
import { checkTarget } from './address';
import { CONSUMERS } from './consumers';
import { asNetError, guardedHop, type GuardedFetchDeps } from './guarded-fetch';
import { readGuardedResponse } from './guarded-response';

/**
 * Sends to an address that a device named (L03 §5.11, L24 §5.10). It is no `fetch` with a body: only
 * this consumer carries something out, and what it sends is the owner's.
 */
export interface GuardedPush {
  /** Resolves the host and refuses what `post` would refuse. Connects to nothing. */
  check(url: string): Promise<void>;
  /** One request, and no redirect is followed. Nothing of the answer but its status comes back. */
  post(
    url: string,
    request: { headers: Record<string, string>; body: Uint8Array },
  ): Promise<{ status: number }>;
}

const policy = CONSUMERS.push;
const context = { consumer: 'push', policy, sessionId: undefined, local: false } as const;

export function createGuardedPush(deps: Omit<GuardedFetchDeps, 'mediaAllowlist'>): GuardedPush {
  const { clock } = deps;
  async function target(rawUrl: string) {
    const url = URL.parse(rawUrl);
    if (!url) throw new KodaError('net.blocked_scheme', { detail: 'unparsable url' });
    return { url, checked: await checkTarget(url, context, deps) };
  }
  async function guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw asNetError(error);
    }
  }
  return {
    check: (rawUrl) => guarded(async () => void (await target(rawUrl))),
    post: (rawUrl, { headers: own, body }) =>
      guarded(async () => {
        const deadline = clock.now() + policy.totalMs;
        const { url, checked } = await target(rawUrl);
        const headers = { ...own, accept: policy.accept, 'user-agent': policy.userAgent };
        const res = await guardedHop(
          deps,
          url,
          checked,
          headers,
          policy,
          deadline,
          undefined,
          'POST',
          body,
        );
        const status = res.statusCode ?? 0;
        // An answer that is too long or too slow is cut off. Its status came before.
        await readGuardedResponse(res, {
          url,
          loopback: false,
          policy,
          deadline,
          maxBytes: policy.maxBytes,
          clock,
          signal: undefined,
        }).catch(() => undefined);
        return { status };
      }),
  };
}

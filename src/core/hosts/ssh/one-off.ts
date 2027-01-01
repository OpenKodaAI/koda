import type { Clock } from '../../kernel';
import { detectPlatform, type Platform } from '../probe';
import type { HostLink } from '../ports';
import type { HostRecord } from '../record';
import type { AttemptRequest, Attempts, Stage } from './attempt';
import { createHostLink } from './link';
import { createChannelPool } from './pool';
import type { CheckedKey } from './trust';

/**
 * One connection of its own, for a test (L24b §5.4). Nothing is stored and no state changes. `work`
 * gets the link once its system is known, and the connection ends with it.
 */
export async function withOneLink<T>(
  { attempts, clock }: { attempts: Attempts; clock: Clock },
  host: HostRecord,
  request: Pick<AttemptRequest, 'signal' | 'through'> & {
    onStage(stage: Stage | 'platform'): void;
    onKey(key: CheckedKey): void;
  },
  work: (link: HostLink, found: Platform) => Promise<T>,
): Promise<T> {
  const { signal } = request;
  const plan = await attempts.plan(host);
  const first = await attempts.open(plan, request);
  const pool = createChannelPool({
    first,
    clock,
    more: () => attempts.again(plan, first.key, request),
    onUse: () => undefined,
  });
  try {
    request.onStage('platform');
    const { id: hostId, namespace } = host;
    const bare = createHostLink({ hostId, namespace, platform: 'posix', first, pool });
    const found = await detectPlatform(bare, clock, signal);
    return await work({ ...bare, platform: found.platform }, found);
  } finally {
    pool.end();
  }
}

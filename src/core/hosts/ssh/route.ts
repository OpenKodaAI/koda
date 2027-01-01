import { KodaError } from '../../kernel';
import type { HostRecord } from '../record';
import { LinkFailure } from './failure';
import type { Hop, Target } from './target';

/** The jump hosts between this computer and a host (L24b §5.2, §5.3 rule 5). */

/** As in L24b §5.2. A way with more is taken for a circle. */
export const MAX_JUMPS = 3;

export interface RouteDeps {
  get(id: string): HostRecord | undefined;
  /**
   * The row of a hop that the user's file names, reached through `before`. Undefined when there is
   * none and the caller must not make one.
   */
  hop(hop: Hop, before: string | null): HostRecord | undefined;
  target(host: HostRecord): Promise<Target>;
}

const cycle = () => new LinkFailure('needs-user', 'host.jump_cycle');

/** Each hop has a row of its own, so that its key is checked like the key of any host. */
export function jumpOf(
  host: Pick<HostRecord, 'jumpHostId'>,
  hops: readonly Hop[] | undefined,
  { get, hop: rowOf }: Pick<RouteDeps, 'get' | 'hop'>,
): HostRecord | undefined {
  if (host.jumpHostId !== null) {
    const jump = get(host.jumpHostId);
    if (!jump || jump.archivedAt !== null) throw new LinkFailure('needs-user', 'host.not_found');
    return jump;
  }
  if (!hops?.length) return undefined;
  if (hops.length > MAX_JUMPS) throw cycle();
  let last: HostRecord | undefined;
  for (const hop of hops) {
    last = rowOf(hop, last?.id ?? null);
    if (!last) throw new LinkFailure('key-unknown', 'host.untrusted_key');
  }
  return last;
}

/**
 * The host in front of this one, once the whole way is known to end. It is checked before the first
 * socket: two hosts that wait for each other would else wait for ever.
 */
export async function routeOf(
  host: HostRecord,
  hops: readonly Hop[] | undefined,
  deps: RouteDeps,
): Promise<HostRecord | undefined> {
  const first = jumpOf(host, hops, deps);
  const seen = new Set([host.id]);
  for (let at = first; at; at = jumpOf(at, (await deps.target(at)).hops, deps)) {
    if (seen.has(at.id) || seen.size > MAX_JUMPS) throw cycle();
    seen.add(at.id);
  }
  return first;
}

/** The hosts on the way, from this computer on. A hop without a row yet ends the list (R5563). */
export async function wayTo(host: HostRecord, first: Target, deps: RouteDeps): Promise<string[]> {
  const way: string[] = [];
  try {
    let at = jumpOf(host, first.hops, deps);
    while (at && at.id !== host.id && !way.includes(at.id) && way.length < MAX_JUMPS) {
      way.unshift(at.id);
      at = jumpOf(at, (await deps.target(at)).hops, deps);
    }
  } catch (error) {
    if (!(error instanceof KodaError)) throw error;
  }
  return way;
}

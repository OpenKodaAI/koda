import { lstatSync, realpathSync, type BigIntStats, type Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import type { DropIdentity } from '@koda/contracts/host-bridge';
import { PathGrantSchema } from '@koda/contracts/schemas/path-grant';
import { matchesDrop, KodaError, type Clock } from '../kernel';
import type { RandomBytes } from './crypto';
import type { PathGrantTarget, PathGrants } from './ports';

/**
 * Path grants (L03 §5.8): the Core reads a user file, or writes an export, only through a grant
 * minted from a path main obtained from a native picker or a drop. A grant is a 128-bit random
 * token (base64url, 22 characters), bound to the client that asked, valid 10 minutes, redeemable
 * once. Held in memory only.
 */

export const PATH_GRANT_TTL_MS = 10 * 60_000;
const TOKEN_BYTES = 16;

interface Grant extends PathGrantTarget {
  clientId: string;
  expiresAt: number;
}

function checkDrop(
  path: string,
  real: string,
  stat: Stats | BigIntStats,
  identity: DropIdentity,
): PathGrantTarget {
  if (real !== path || !stat.ino || !matchesDrop(identity, stat))
    throw new KodaError('path.grant_invalid');
  if (stat.isDirectory()) return { path, kind: 'directory', identity };
  if (stat.isFile() && Number(stat.nlink) === 1) return { path, kind: 'file', identity };
  throw new KodaError('path.grant_invalid');
}

export async function inspectDrop(path: string, identity: DropIdentity): Promise<PathGrantTarget> {
  try {
    const real = await realpath(path);
    const stat = 'mtimeNs' in identity ? await lstat(path, { bigint: true }) : await lstat(path);
    return checkDrop(path, real, stat, identity);
  } catch {
    throw new KodaError('path.grant_invalid');
  }
}

function consume({ path, kind, identity }: PathGrantTarget): PathGrantTarget {
  if (!identity) return { path, kind };
  try {
    const real = realpathSync.native(path);
    const stat = 'mtimeNs' in identity ? lstatSync(path, { bigint: true }) : lstatSync(path);
    const current = checkDrop(path, real, stat, identity);
    if (current.kind === kind) return current;
  } catch {
    // A vanished path must be indistinguishable from a replaced one.
  }
  throw new KodaError('path.grant_invalid');
}

export function createPathGrants(deps: { clock: Clock; random: RandomBytes }): PathGrants & {
  /** Drops expired grants (called on every grant). */
  prune(): void;
} {
  const grants = new Map<string, Grant>();

  const prune = () => {
    const now = deps.clock.now();
    for (const [token, grant] of grants) if (grant.expiresAt <= now) grants.delete(token);
  };

  return {
    prune,
    revokeClient(clientId) {
      for (const [key, grant] of grants) if (grant.clientId === clientId) grants.delete(key);
    },
    grant(targets, clientId) {
      prune();
      const expiresAt = deps.clock.now() + PATH_GRANT_TTL_MS;
      return targets.map((target) => {
        const token = deps.random(TOKEN_BYTES).toString('base64url');
        const { path, kind, identity } = target;
        grants.set(token, {
          path,
          kind,
          clientId,
          expiresAt,
          ...(identity ? { identity: { ...identity } } : {}),
        });
        return token;
      });
    },
    redeem(token, clientId) {
      const invalid = () => new KodaError('path.grant_invalid');
      if (!PathGrantSchema.safeParse(token).success) throw invalid();
      const grant = grants.get(token);
      if (!grant || grant.clientId !== clientId) throw invalid();
      grants.delete(token);
      if (grant.expiresAt <= deps.clock.now()) throw invalid();
      return consume(grant);
    },
  };
}

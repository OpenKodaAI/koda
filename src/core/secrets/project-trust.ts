import { lstatSync } from 'node:fs';
import * as z from 'zod';
import { Sha256Schema } from '@koda/contracts/entities/uploads';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { canonical, pathApi } from './folder-paths';
import type { FolderTrustDeps } from './folder-trust';
import { projectConfig } from './project-config';

type Snapshot = Pick<Awaited<ReturnType<typeof projectConfig>>, 'configHash' | 'configFiles'>;
type Owner<T> = (tx: WriteTx) => T;
type Review = { configHash: string | null; prior: string | undefined };

export interface ProjectTrust {
  /** A folder that nobody can trust (L03 §5.13). */
  forbidden(path: string): Promise<boolean>;
  preview(path: string): Promise<Snapshot>;
  current(path: string): string | undefined;
  sign<T>(
    path: string,
    digest: string,
    principal: Principal,
    write: Owner<T>,
    review: Review,
  ): Promise<T>;
  revoke<T>(
    path: string,
    principal: Principal,
    write: Owner<T>,
    expectedDigest: string,
  ): Promise<T>;
}

interface FolderMutations {
  forbidden(path: string): Promise<boolean>;
  visible(path: string): boolean;
  grant<T>(
    path: string,
    principal: Principal,
    config: Snapshot,
    write: Owner<T>,
    recheck: () => void,
  ): Promise<T>;
  revoke<T>(
    present: string[],
    principal: Principal,
    write: Owner<T>,
    recheck: () => void,
  ): Promise<T>;
}

const envelope = z.tuple([
  z.literal('project'),
  z.literal('v1'),
  Sha256Schema,
  z.union([Sha256Schema, z.literal('-')]),
]);

export function createProjectTrust(deps: FolderTrustDeps, folders: FolderMutations): ProjectTrust {
  const api = pathApi(deps.platform);
  const exact = deps.db.conn.prepare(
    `select path, granted_at, granted_by, config_hash, revoked_at from trusted_folders where path = ? and revoked_at is null`,
  );
  function stored(path: string) {
    return exact.get(path) as Record<string, string | number | null> | undefined;
  }
  function decode(hash: unknown) {
    if (typeof hash !== 'string') return undefined;
    return envelope.safeParse(hash.split(':')).data?.[2];
  }
  function current(path: string) {
    const row = stored(path);
    if (!row) return undefined;
    return decode(deps.vault.effectiveCovered('trusted_folders', row)?.config_hash);
  }
  function requireRoot(path: string) {
    if (canonical(path, api) !== path || !lstatSync(path, { throwIfNoEntry: false })?.isDirectory())
      throw new KodaError('code.hash_stale');
  }
  async function snapshot(path: string) {
    requireRoot(path);
    if (await folders.forbidden(path)) throw new KodaError('folder.forbidden');
    requireRoot(path);
    const result = await projectConfig(path, api, deps.random);
    requireRoot(path);
    return result;
  }
  return {
    forbidden: folders.forbidden,
    async preview(path) {
      const { configFiles, reviewHash } = await snapshot(path);
      return { configFiles, configHash: reviewHash };
    },
    current,
    async sign(path, digest, principal, write, review) {
      deps.vault.requireSigning();
      if (!Sha256Schema.safeParse(digest).success) throw new KodaError('code.hash_stale');
      const { configFiles, configHash, reviewHash } = await snapshot(path);
      if (reviewHash !== review.configHash) throw new KodaError('code.hash_stale');
      deps.vault.requireSigning();
      const signed = { configFiles, configHash: `project:v1:${digest}:${configHash ?? '-'}` };
      return folders.grant(path, principal, signed, write, () => {
        requireRoot(path);
        if (current(path) !== review.prior) throw new KodaError('code.hash_stale');
      });
    },
    async revoke(path, principal, write, expectedDigest) {
      // This unverified comparison can only narrow access, even while locked.
      // A replacement grant at the old path belongs to an independent decision.
      const matches = () =>
        folders.visible(path) && decode(stored(path)?.config_hash) === expectedDigest;
      if (!matches()) return deps.db.write(write);
      return folders.revoke([path], principal, write, () => {
        if (!matches()) throw new KodaError('code.hash_stale');
      });
    },
  };
}

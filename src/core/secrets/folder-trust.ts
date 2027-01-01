import type { TrustedFolder } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { KodaOutputs } from '@koda/contracts/rpc';
import type { ChangeFeed, Db, WriteTx } from '../db';
import { KodaError, isKodaError, toIso, type Clock } from '../kernel';
import { canonicalRow } from './covered-rows';
import type { RandomBytes } from './crypto';
import { vaultTopic, type Emitter } from './emit';
import {
  canonical,
  isForbiddenFolder,
  isWithin,
  pathApi,
  resolvedForCheck,
  stripTrailing,
} from './folder-paths';
import type { FolderTrust } from './ports';
import { configFilesOf, projectConfig } from './project-config';
import { createProjectTrust } from './project-trust';
import { trustedFoldersEntry } from './row-mac/entries/others';
import type { Vault } from './vault';

/**
 * Folder trust (L03 §4.3, §5.13). `trusted_folders` is the source of truth. A trust is a covered
 * write signed through the §5.14 write protocol: it needs an unlocked vault (`vault.locked` /
 * `vault.unavailable`, or `anchor_unavailable`). An untrust never fails on vault state: a signed
 * delete when possible, the revocation overlay otherwise (L03 AC 49).
 */

interface Row {
  path: string;
  granted_at: number;
}

export interface FolderTrustDeps {
  db: Db;
  random: RandomBytes;
  feed: ChangeFeed;
  clock: Clock;
  emit: Emitter;
  vault: Vault;
  platform: string;
  /** The Koda data directory (and any other Koda data dir to protect). */
  dataDirs: readonly string[];
  homeDir(): Promise<string>;
  /** Called after a revocation went to the overlay (the merge is retried later). */
  onOverlay?: () => void;
}

const TABLE = 'trusted_folders';

/** `prepareCovered`, then the owner's `db.write`; a stale ticket (`db.conflict`) retries once. */
async function signedWrite<T>(
  deps: FolderTrustDeps,
  changes: readonly { table: string; key: string; op: 'insert' | 'update' | 'delete' }[],
  fn: (tx: WriteTx, ticket: unknown) => T,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const ticket = await deps.vault.prepareCovered(changes);
    try {
      return deps.db.write((tx) => {
        // Bind the ticket to rollback before any owner recheck can reject the write.
        deps.vault.applyCovered(tx, ticket);
        return fn(tx, ticket);
      });
    } catch (error) {
      if (attempt === 0 && isKodaError(error) && error.code === 'db.conflict') continue;
      throw error;
    }
  }
}

export function createFolderTrust(deps: FolderTrustDeps) {
  const api = pathApi(deps.platform);
  const listStmt = deps.db.conn.prepare(
    `select path, granted_at from trusted_folders f where revoked_at is null
       and not exists (select 1 from guardrail_narrowings n
         where n.tbl = 'trusted_folders' and n.row_key = f.path and n.col = '*')
     order by path`,
  );
  const grantStmt = deps.db.conn.prepare(
    `select path, granted_at, granted_by, config_hash, revoked_at from trusted_folders
      where revoked_at is null`,
  );
  /** Rows a revocation overlay hides are absent at once (§5.14 item 1). */
  const rows = () => listStmt.all() as Row[];
  /**
   * The grants decisions honour: each row verified by M at this read, MAC and version (adv-m3
   * tools #2), so a row inserted or copied back after the load trusts nothing.
   */
  const grants = () =>
    (grantStmt.all() as Record<string, string | number | null>[])
      .filter((r) => deps.vault.effectiveCovered(TABLE, r) !== null)
      .map((r) => String(r.path));
  const visible = (path: string) => rows().some((r) => r.path === path);

  const list = (): TrustedFolder[] =>
    rows().map((r) => ({ path: r.path, grantedAt: toIso(r.granted_at) }));

  const forbidden = async (path: string): Promise<boolean> => {
    const home = await deps.homeDir();
    const dataDirs = deps.dataDirs.flatMap((d) => [d, canonical(d, api) ?? d]);
    const homes = [home, canonical(home, api) ?? home];
    return homes.some((h) => isForbiddenFolder(path, { home: h, dataDirs, api }));
  };

  async function trust(
    inputPath: string,
    principal: Principal,
  ): Promise<KodaOutputs['folders']['trust']> {
    const path = canonical(inputPath, api);
    if (path === undefined) throw new KodaError('fs.not_found');
    if ((await forbidden(path)) || (await forbidden(inputPath))) {
      throw new KodaError('folder.forbidden');
    }
    deps.vault.requireSigning();
    const { configFiles, configHash } = await projectConfig(path, api, deps.random);
    deps.vault.requireSigning(); // the vault may have locked while the files were read
    return grant(path, principal, { configFiles, configHash }, (_tx, changeSeq) => ({
      value: { path, configFiles },
      changeSeq,
    }));
  }

  async function grant<T>(
    path: string,
    principal: Principal,
    {
      configFiles,
      configHash,
    }: Pick<Awaited<ReturnType<typeof projectConfig>>, 'configFiles' | 'configHash'>,
    write: (tx: WriteTx, changeSeq: number) => T,
    recheck?: () => void,
  ): Promise<T> {
    return signedWrite(deps, [{ table: TABLE, key: path, op: 'update' }], (tx, ticket) => {
      recheck?.();
      const row = {
        path,
        granted_at: deps.clock.now(),
        granted_by: principal,
        config_hash: configHash,
        revoked_at: null,
      };
      const mac = deps.vault.rowMac(
        TABLE,
        path,
        canonicalRow(trustedFoldersEntry, row),
        tx,
        ticket,
      );
      tx.conn
        .prepare(
          `insert into trusted_folders (path, granted_at, granted_by, config_hash, revoked_at, mac)
           values (?, ?, ?, ?, null, ?)
           on conflict (path) do update set granted_at = excluded.granted_at,
             granted_by = excluded.granted_by, config_hash = excluded.config_hash,
             revoked_at = null, mac = excluded.mac`,
        )
        .run(path, row.granted_at, principal, configHash, mac);
      // A signed grant supersedes an earlier revocation still waiting in the overlay.
      tx.conn
        .prepare('delete from guardrail_narrowings where tbl = ? and row_key = ?')
        .run(TABLE, path);
      deps.emit.emit(tx, 'folder.trusted', principal, { path, configFiles });
      return write(tx, deps.feed.append(tx, [vaultTopic(path)]));
    });
  }

  /**
   * Never fails on vault state (§5.14 item 1): a signed delete when the vault is unlocked and main
   * answers the anchor call, otherwise a revocation overlay row merged at the next load.
   */
  async function untrust(
    inputPath: string,
    principal: Principal,
  ): Promise<KodaOutputs['folders']['untrust']> {
    const candidates = new Set([stripTrailing(inputPath, api)]);
    const real = canonical(inputPath, api);
    if (real) candidates.add(real);
    const present = [...candidates].filter((p) => visible(p));
    if (present.length === 0) return { value: { ok: true }, changeSeq: deps.feed.head() };
    return revoke(present, principal, (_tx, changeSeq) => ({
      value: { ok: true as const },
      changeSeq,
    }));
  }

  async function revoke<T>(
    present: string[],
    principal: Principal,
    write: (tx: WriteTx, changeSeq: number) => T,
    recheck?: () => void,
  ): Promise<T> {
    let ownerStarted = false;
    const finish = (tx: WriteTx) => {
      for (const path of present) deps.emit.emit(tx, 'folder.untrusted', principal, { path });
      const seq = deps.feed.append(
        tx,
        present.map((p) => ({ topic: 'vault', entityId: p, op: 'delete' as const })),
      );
      ownerStarted = true;
      return write(tx, seq);
    };
    try {
      return await signedWrite(
        deps,
        present.map((key) => ({ table: TABLE, key, op: 'delete' as const })),
        (tx) => {
          recheck?.();
          const del = tx.conn.prepare('delete from trusted_folders where path = ?');
          for (const path of present) del.run(path);
          return finish(tx);
        },
      );
    } catch (error) {
      if (
        ownerStarted ||
        !isKodaError(error) ||
        (error.code !== 'vault.locked' && error.code !== 'vault.unavailable')
      ) {
        throw error;
      }
      const result = deps.db.write((tx) => {
        recheck?.();
        for (const path of present) deps.vault.revokeCovered(tx, TABLE, path, principal);
        return finish(tx);
      });
      deps.onOverlay?.();
      return result;
    }
  }

  const port: FolderTrust = {
    list,
    isTrusted(path) {
      // Resolved first: a lexical prefix test would trust `<trusted>/../x` or a link inside.
      const target = resolvedForCheck(path.normalize('NFC'), api);
      return target !== undefined && grants().some((p) => isWithin(p, target, api));
    },
    configFiles: (path) => configFilesOf(path, api),
  };

  const projectTrust = createProjectTrust(deps, { forbidden, visible, grant, revoke });
  return { trust, untrust, list, port, projectTrust };
}

export type FolderTrustImpl = ReturnType<typeof createFolderTrust>;

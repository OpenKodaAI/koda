import { createHash, randomBytes } from 'node:crypto';
import * as z from 'zod';
import { Sha256Schema } from '@koda/contracts/entities/uploads';
import type { ProjectPlace } from '../../code';
import { publishEvent, type WriteTx } from '../../db';
import type { HostDriver } from '../../hosts';
import { KodaError } from '../../kernel';
import { isForbiddenFolder, type SecretsApi } from '../../secrets';
import { rulesOf } from '../../workspace';
import type { CoveredSigning } from './covered';
import type { Kernel } from './types';

/**
 * The trust of a person in a project on a host (L20 §5.1, L03 §5.13). The signed row is one of the
 * trusted folders of this desktop. Its key names the host too, so it is the path of no folder here
 * and gives nothing to a folder of the same path on another computer.
 */

const TABLE = 'trusted_folders';
const PREFIX = 'ssh://';
/** A path of Windows begins with its drive, so it gets the `/` that the others have (R5077). */
const keyOf = (hostId: string, path: string) =>
  `${PREFIX}${hostId}${path.startsWith('/') ? '' : '/'}${path}`;

/** The trusted folders of one host. */
export function foldersOf(conn: WriteTx['conn'], hostId: string): string[] {
  const start = `${PREFIX}${hostId}/`;
  return conn
    .prepare('select path from trusted_folders where substr(path, 1, ?) = ? order by path')
    .pluck()
    .all(start.length, start) as string[];
}

/** The folders of this computer: that of a project on a host is shown and revoked with the project. */
export const onThisComputer = (api: SecretsApi): SecretsApi => ({
  ...api,
  async listFolders() {
    const { items } = await api.listFolders();
    return { items: items.filter(({ path }) => !path.startsWith(PREFIX)) };
  },
});

/** The files of a trust dialog, and how much of them is read. The same as for a folder here. */
export const CONFIG_ENTRIES = [
  'AGENTS.md',
  'CLAUDE.md',
  '.mcp.json',
  '.agents/skills/',
  '.claude/skills/',
  '.koda/',
] as const;
const FILE_BYTES = 1024 * 1024;
const ALL_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 2_000;

const envelope = z.tuple([
  z.literal('project'),
  z.literal('v1'),
  Sha256Schema,
  z.union([Sha256Schema, z.literal('-')]),
]);
const digestOf = (hash: unknown) =>
  typeof hash === 'string' ? envelope.safeParse(hash.split(':')).data?.[2] : undefined;

/**
 * What a trust dialog shows of the project, and a digest of all of it. The rules are those of a
 * folder here: no link is followed, and past the limits the digest fits nothing.
 */
export async function hostProjectConfig(files: HostDriver['files'], folder: string) {
  const { join } = rulesOf(folder);
  const configFiles: string[] = [];
  const parts: string[] = [];
  let bytes = 0;
  let count = 0;
  let over = false;

  async function file(path: string, name: string): Promise<string> {
    count += 1;
    const limit = Math.min(FILE_BYTES, ALL_BYTES - bytes);
    if (count > MAX_FILES || limit <= 0) {
      over = true;
      return '';
    }
    const data = await files.read(path, { offset: 0, length: limit + 1 });
    if (data.length > limit) over = true;
    bytes += Math.min(data.length, limit);
    return JSON.stringify(['file', name, createHash('sha256').update(data).digest('hex')]);
  }
  async function walk(path: string, name: string): Promise<void> {
    if (over) return;
    const entries = (await files.list(path)).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (entries.length + count > MAX_FILES) {
      over = true;
      return;
    }
    for (const entry of entries) {
      const at = join(path, entry.name);
      const named = `${name}${entry.name}`;
      if (entry.kind === 'dir') await walk(at, `${named}/`);
      else if (entry.kind === 'symlink')
        parts.push(JSON.stringify(['link', named, await files.readLink(at)]));
      else if (entry.kind === 'file') parts.push(await file(at, named));
      else throw new KodaError('folder.forbidden');
    }
  }
  /** A link in the place of the entry, or of a folder on the way to it, is shown and not followed. */
  async function find(entry: string) {
    let at = folder;
    const names = entry.replace(/\/$/, '').split('/');
    for (const name of names) {
      at = join(at, name);
      const stat = await files.lstat(at);
      if (!stat) return undefined;
      if (stat.kind === 'symlink') return { at, kind: 'symlink' } as const;
      if (stat.kind !== 'dir')
        return stat.kind === 'file' && !entry.endsWith('/')
          ? ({ at, kind: 'file' } as const)
          : undefined;
    }
    return entry.endsWith('/') ? ({ at, kind: 'dir' } as const) : undefined;
  }

  const places = await Promise.all(CONFIG_ENTRIES.map(find));
  for (const [i, entry] of CONFIG_ENTRIES.entries()) {
    const place = places[i];
    if (!place) continue;
    configFiles.push(entry);
    parts.push(JSON.stringify(['entry', entry, place.kind]));
    if (place.kind === 'dir') await walk(place.at, entry);
    else if (place.kind === 'file') parts.push(await file(place.at, entry));
    else parts.push(JSON.stringify(['link', place.at, await files.readLink(place.at)]));
  }
  if (configFiles.length === 0) return { configFiles, configHash: null, reviewHash: null };
  if (over) parts.push('over-limit');
  const digest = (more: string) =>
    createHash('sha256')
      .update(parts.join('\n') + more)
      .digest('hex');
  const reviewHash = digest('');
  return {
    configFiles,
    reviewHash,
    configHash: over ? digest(randomBytes(16).toString('hex')) : reviewHash,
  };
}

export function hostProjectTrust(
  k: Kernel,
  deps: {
    signing: CoveredSigning;
    hostId: string;
    driver(): Promise<HostDriver>;
    /** Whether Koda may work in this folder of the host at all. */
    allowed(path: string): boolean;
    /** The home folder there. */
    home(): string;
  },
): ProjectPlace['trust'] {
  const { signing, hostId } = deps;

  async function snapshot(path: string) {
    const { files } = await deps.driver();
    if (!deps.allowed(path)) throw new KodaError('folder.forbidden');
    const [real, stat] = await Promise.all([files.realpath(path), files.lstat(path)]);
    if (real !== path || stat?.kind !== 'dir') throw new KodaError('code.hash_stale');
    return hostProjectConfig(files, path);
  }
  function current(path: string): string | undefined {
    return digestOf(signing.effective(TABLE, keyOf(hostId, path))?.['config_hash']);
  }

  return {
    async forbidden(path) {
      const home = deps.home();
      return isForbiddenFolder(path, { home, dataDirs: [], api: rulesOf(home) });
    },
    async preview(path) {
      const { configFiles, reviewHash } = await snapshot(path);
      return { configFiles, configHash: reviewHash };
    },
    current,
    async sign(path, digest, principal, write, review) {
      if (!Sha256Schema.safeParse(digest).success) throw new KodaError('code.hash_stale');
      if (signing.locked()) throw new KodaError('vault.locked');
      const { configFiles, configHash, reviewHash } = await snapshot(path);
      if (reviewHash !== review.configHash) throw new KodaError('code.hash_stale');
      const key = keyOf(hostId, path);
      return signing.write([{ table: TABLE, key, op: 'update' }], (tx, ticket) => {
        if (current(path) !== review.prior) throw new KodaError('code.hash_stale');
        const row = {
          granted_at: k.clock.now(),
          granted_by: principal,
          config_hash: `project:v1:${digest}:${configHash ?? '-'}`,
          revoked_at: null,
        };
        const mac = signing.macOf(TABLE, key, row, tx, ticket);
        tx.conn
          .prepare(
            `insert into trusted_folders (path, granted_at, granted_by, config_hash, revoked_at, mac)
             values (?, ?, ?, ?, null, ?)
             on conflict (path) do update set granted_at = excluded.granted_at,
               granted_by = excluded.granted_by, config_hash = excluded.config_hash,
               revoked_at = null, mac = excluded.mac`,
          )
          .run(key, row.granted_at, principal, row.config_hash, mac);
        tx.conn
          .prepare('delete from guardrail_narrowings where tbl = ? and row_key = ?')
          .run(TABLE, key);
        publishEvent(k, tx, 'folder.trusted', principal, { path: key, configFiles });
        return write(tx);
      });
    },
    revoke(path, principal, write, expectedDigest) {
      const key = keyOf(hostId, path);
      // A newer yes for this folder is a decision of its own, and it stays.
      const mine = () => digestOf(signing.stored(TABLE, key)?.['config_hash']) === expectedDigest;
      return signing.remove(
        () => (mine() ? [{ table: TABLE, key }] : []),
        principal,
        (tx) => {
          if (mine()) {
            tx.conn.prepare('delete from trusted_folders where path = ?').run(key);
            publishEvent(k, tx, 'folder.untrusted', principal, { path: key });
          }
          return write(tx);
        },
      );
    },
  };
}

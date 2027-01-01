import type { Readable } from 'node:stream';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { SpaceReservation } from '../storage';
import type { ArtifactDeps } from './ports';
import type { Row, Version, Catalog } from './rows';
import { changed } from './rows';
import { VERSION_LIMIT } from './file-types';

const HISTORY = 20;
const HISTORY_BYTES = 500_000_000;
const FILE_CAP = 5000;
export const RETENTION_MS = 30 * 86_400_000;
export const ownerId = (id: string, version: number) => `${id}:${version}`;
type Copy = Pick<Version, 'version' | 'size_bytes'> & { blob_id: string | null };

export function retained(entries: readonly Copy[]) {
  // Prefer v1 only if it fits alongside the newest states. A missing copy costs zero bytes.
  const ordered = [...entries].sort((a, b) => b.version - a.version);
  const first = ordered.find((row) => row.version === 1);
  const keep = ordered.slice(0, HISTORY);
  if (first && ordered.length > HISTORY) keep[HISTORY - 1] = first;
  let bytes = 0;
  const result = new Set<number>();
  for (const item of keep) {
    if (item.blob_id) bytes += item.size_bytes;
    if (bytes > HISTORY_BYTES) break;
    result.add(item.version);
  }
  return result;
}

export function release(
  deps: ArtifactDeps,
  tx: WriteTx,
  row: Row,
  entry: Version,
  pruned?: Set<string>,
) {
  const blob = entry.blob_id;
  if (!blob) return 0;
  const id = ownerId(row.id, entry.version);
  if (pruned) {
    deps.blobs.pruneVersion(tx, blob, id);
    if (deps.blobs.info(blob)?.refs === 0) pruned.add(blob);
  } else deps.blobs.removeRef(tx, blob, { kind: 'artifact_version', id });
  return row.host_id ? 0 : entry.size_bytes;
}

export function purge(
  deps: ArtifactDeps,
  db: Catalog,
  tx: WriteTx,
  row: Row,
  reason: 'untracked' | 'purged',
) {
  let bytes = 0;
  for (const entry of db.versions(row.id)) bytes += release(deps, tx, row, entry);
  if (reason === 'untracked') db.exclusions.remember(row);
  tx.conn.prepare('delete from artifacts where id=?').run(row.id);
  if (bytes) deps.accounting.applyDelta(tx, row.agent_id, { artifacts: -bytes });
  changed(deps, tx, { ...row, state: 'deleted' }, { reason });
}

export function enforceCap(deps: ArtifactDeps, db: Catalog, tx: WriteTx, row: Row) {
  const extra = tx.conn
    .prepare(
      `select * from artifacts where agent_id=? and id!=? and state='present'
 order by updated_at desc,id desc limit -1 offset ?`,
    )
    .all(row.agent_id, row.id, FILE_CAP - 1) as Row[];
  for (const old of extra) purge(deps, db, tx, old, 'untracked');
}
export function reserve(
  deps: Pick<ArtifactDeps, 'accounting'>,
  id: string,
  n: number,
): SpaceReservation {
  const agent = deps.accounting.reserve(id, n);
  try {
    const workspace = deps.accounting.reserveWorkspace(n, 'artifact');
    return {
      release() {
        workspace.release();
        agent.release();
      },
    };
  } catch (error) {
    agent.release();
    throw error;
  }
}

export function copyAllowed(deps: ArtifactDeps, row: Row) {
  if (row.size_bytes > VERSION_LIMIT) return null;
  try {
    return reserve(deps, row.agent_id, row.size_bytes);
  } catch (error) {
    if (
      error instanceof KodaError &&
      ['storage.quota_exceeded', 'storage.workspace_full', 'storage.disk_full'].includes(error.code)
    )
      return null;
    throw error;
  }
}

export function remember(
  deps: ArtifactDeps,
  db: Catalog,
  tx: WriteTx,
  row: Row,
  entry: Version,
  pruned: Set<string>,
) {
  let added = entry.blob_id && !row.host_id ? entry.size_bytes : 0;
  const previous = db.versions(row.id).find((old) => old.version === entry.version);
  if (previous) {
    if (previous.blob_id !== entry.blob_id) added -= release(deps, tx, row, previous, pruned);
    else if (previous.blob_id) added = 0;
  }
  tx.conn
    .prepare(
      `insert into artifact_versions(artifact_id,version,blob_id,size_bytes,content_hash,author,run_id,created_at,remote_blob_id)
  values(@artifact_id,@version,@blob_id,@size_bytes,@content_hash,@author,@run_id,@created_at,@remote_blob_id)
  on conflict(artifact_id,version) do update set blob_id=@blob_id,size_bytes=@size_bytes,content_hash=@content_hash,
    author=@author,run_id=@run_id,remote_blob_id=@remote_blob_id`,
    )
    .run(entry);
  const entries = db.versions(row.id);
  const keep = retained(entries);
  for (const old of entries) {
    if (keep.has(old.version)) continue;
    added -= release(deps, tx, row, old, pruned);
    tx.conn
      .prepare('delete from artifact_versions where artifact_id=? and version=?')
      .run(row.id, old.version);
  }
  return added;
}

export async function recordCopy(
  deps: ArtifactDeps,
  row: Row,
  mime: string,
  source: () => Readable,
  commit: (tx: WriteTx, id: string | null) => void,
) {
  const lease = copyAllowed(deps, row);
  if (!lease) {
    deps.db.write((tx) => commit(tx, null));
    return;
  }
  try {
    await deps.blobs.put(
      source(),
      { kind: 'artifact_version', id: ownerId(row.id, row.current_version) },
      {
        expectedId: 'blb_' + row.content_hash,
        mime,
        maxBytes: VERSION_LIMIT,
        bind: commit,
      },
    );
  } finally {
    lease.release();
  }
}

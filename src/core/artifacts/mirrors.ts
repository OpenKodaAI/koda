import { isId } from '@koda/contracts/ids';
import type { LinkArtifact } from '@koda/contracts/link/shared';
import type { WriteTx } from '../db';
import { isKodaError, KodaError } from '../kernel';
import { byName, safeName } from './file-types';
import { forbidden } from './paths';
import type { ArtifactDeps, ArtifactMirror, MirroredArtifacts } from './ports';
import { changed, type Catalog, type Row, type Version } from './rows';
import { enforceCap, ownerId, remember } from './versions';

/**
 * Files that the agents of a host made (L14 §5.6, L24b §5.12). The desktop knows of one from the
 * event that shows it and brings its bytes when somebody opens it. None of them has a path here.
 */

/** The search and the list show a summary, so a file has no text of its own before it is here. */
const NOTHING_LOCAL = {
  search_text: '',
  file_key: null,
  transparent: null,
  registered_root: null,
  registered_root_key: null,
  registered_proof: null,
  pending_version_until: null,
};

export function mirrors(
  deps: ArtifactDeps,
  db: Catalog,
): MirroredArtifacts & {
  fetch(row: Row, version: Version, check: () => void): Promise<Version>;
} {
  const titleOf = deps.db.conn.prepare('select title from conversations where id = ?').pluck();

  /** An agent of a host works in one folder over all of its sessions, so any of them may show it. */
  function rowOf(from: ArtifactMirror, file: LinkArtifact) {
    const { hostId, agentId } = from;
    if (!isId('agt', agentId) || !isId('hst', hostId)) forbidden();
    const before = db.optional(file.id);
    if (before && (before.host_id !== hostId || before.agent_id !== agentId)) forbidden();
    const type = safeName(file.name) ? byName(file.name) : null;
    if (!type) forbidden();
    const now = deps.clock.now();
    const row: Row = {
      ...NOTHING_LOCAL,
      ...type,
      id: file.id,
      agent_id: agentId,
      title: file.name,
      path: `remote/${hostId}/${file.id}`,
      summary: file.summary,
      size_bytes: file.sizeBytes,
      content_hash: file.blobId.slice(4),
      mtime_ms: now,
      current_version: file.version,
      state: 'present',
      origin_kind: 'conversation',
      origin_id: before?.origin_id ?? from.conversationId,
      origin_label:
        before?.origin_label ?? String(titleOf.get(from.conversationId) ?? '').slice(0, 512),
      state_changed_at: now,
      created_at: before?.created_at ?? now,
      updated_at: now,
      host_id: hostId,
      mirror_session_id: from.sessionId,
      run_id: before?.run_id ?? from.runId,
    };
    return { before, row };
  }

  function keep(tx: WriteTx, from: ArtifactMirror, files: readonly LinkArtifact[]): void {
    const pruned = new Set<string>();
    for (const file of files) {
      const { before, row } = rowOf(from, file);
      // An older event tells what the file is now, so the next one may say nothing new.
      if (before && row.current_version <= before.current_version) continue;
      db.save(row);
      const version: Version = {
        artifact_id: row.id,
        version: row.current_version,
        blob_id: null,
        remote_blob_id: file.blobId,
        size_bytes: row.size_bytes,
        content_hash: row.content_hash,
        author: 'agent',
        run_id: from.runId,
        created_at: row.updated_at,
      };
      remember(deps, db, tx, row, version, pruned);
      if (!before) enforceCap(deps, db, tx, row);
      changed(deps, tx, row, before ? { author: 'agent' } : 'created');
    }
    if (pruned.size)
      tx.afterCommit(() => {
        for (const id of pruned)
          deps.blobs
            .dropPrunedVersion(id)
            .catch(() => deps.logger.warn('artifact prune failed', { id }));
      });
  }

  const shown = deps.db.conn.prepare(
    `select id, title as name, summary, current_version as version, size_bytes as sizeBytes,
            'blb_' || content_hash as blobId
       from artifacts where id = ? and host_id is null and state = 'present'`,
  );

  function of(ids: readonly string[]): LinkArtifact[] {
    return [...new Set(ids)].flatMap((id) => (shown.get(id) as LinkArtifact | undefined) ?? []);
  }

  async function fetch(row: Row, version: Version, check: () => void) {
    if (!row.host_id || version.blob_id) return version;
    const remote = version.remote_blob_id;
    if (!remote || !deps.hosts) throw new KodaError('host.offline');
    const lease = deps.accounting.reserveWorkspace(version.size_bytes, 'artifact');
    try {
      const stream = await deps.hosts.read(row.host_id, remote);
      await deps.blobs.put(
        stream,
        { kind: 'artifact_version', id: ownerId(row.id, version.version) },
        {
          maxBytes: version.size_bytes,
          expectedId: remote,
          bind(tx, id, size) {
            check();
            if (size !== version.size_bytes || id !== 'blb_' + version.content_hash) forbidden();
            const updated = tx.conn
              .prepare(
                `update artifact_versions set blob_id=? where artifact_id=? and version=?
         and blob_id is null and remote_blob_id=?`,
              )
              .run(id, row.id, version.version, remote);
            if (!updated.changes) throw new KodaError('db.conflict');
            deps.feed.append(tx, [{ topic: 'artifacts', entityId: row.agent_id, op: 'upsert' }]);
          },
        },
      );
      return db.version(row, version.version);
    } catch (error) {
      // A file above the limit has no copy, and a changed one lost it (§5.6).
      if (isKodaError(error) && error.code === 'blob.not_found')
        throw new KodaError('artifact.no_version_copy');
      throw error;
    } finally {
      lease.release();
    }
  }
  return { keep, of, fetch };
}

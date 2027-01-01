import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import type { BlobVisibility } from './owner-queries';
import type { TemporaryDownload } from './ports';
import type { UploadResources } from './resources';

const kind = 'artifact_download';
const lifetime = 10 * 60_000;
type Grant = Omit<TemporaryDownload, 'source' | 'mime'> & { until: number };

export function createDownloads(deps: UploadResources, visibility: BlobVisibility) {
  const { db, blobs, clock, ids } = deps;
  // Authority lasts only for this Core lifetime. The durable ref just prevents mid-stream GC.
  const active = new Map<string, Grant>();
  const artifact = db.conn
    .prepare(
      `SELECT a.agent_id FROM artifacts a
    JOIN artifact_versions v ON v.artifact_id=a.id AND v.version=a.current_version
    WHERE a.id=? AND a.state='present' AND a.current_version=? AND a.content_hash=?
    AND a.size_bytes=? AND v.size_bytes=a.size_bytes AND v.content_hash=a.content_hash`,
    )
    .pluck();
  function current(grant: Omit<Grant, 'until'>) {
    const owner = artifact.get(grant.artifactId, grant.version, grant.hash, grant.size);
    return typeof owner === 'string' && visibility.agent(grant.principal, owner);
  }
  function allowed(principal: Principal, ownerId: string, blobId: string) {
    const grant = active.get(ownerId);
    return (
      !!grant &&
      principal === grant.principal &&
      blobId === 'blb_' + grant.hash &&
      clock.now() < grant.until &&
      current(grant)
    );
  }
  async function download({ source, mime, ...grant }: TemporaryDownload) {
    if (!current(grant)) throw new KodaError('artifact.no_version_copy');
    const hold = deps.quota.reserveWorkspace(grant.size, 'artifact');
    const id = ids.ulid();
    try {
      const stored = await blobs.put(
        source,
        { kind, id },
        {
          expectedId: 'blb_' + grant.hash,
          maxBytes: grant.size,
          mime,
          bind(tx, _, size) {
            if (size !== grant.size || !current(grant))
              throw new KodaError('artifact.no_version_copy');
            tx.afterCommit(() => {
              active.set(id, { ...grant, until: clock.now() + lifetime });
            });
          },
        },
      );
      return stored.id;
    } finally {
      hold.release();
    }
  }
  async function expire() {
    const refs = db.conn
      .prepare('SELECT owner_id,blob_id FROM blob_refs WHERE owner_kind=?')
      .all(kind) as { owner_id: string; blob_id: string }[];
    await db.writeBatches(refs, (tx, { owner_id: id, blob_id: blobId }) => {
      const grant = active.get(id);
      if (grant && clock.now() < grant.until && 'blb_' + grant.hash === blobId && current(grant))
        return;
      blobs.removeRef(tx, blobId, { kind, id });
      tx.afterCommit(() => {
        active.delete(id);
      });
    });
  }
  return { download, allowed, expire };
}

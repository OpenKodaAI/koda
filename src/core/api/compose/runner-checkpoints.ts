import { createHash } from 'node:crypto';
import type { EngineRuns } from '../../engine';
import type { Storage } from '../../storage';
import type { ToolCheckpoints } from '../../tools';
import type { Workspace } from '../../workspace';
import type { Kernel } from './types';

/**
 * File tools' preimage checkpoints (L06 §2.6, §5.13; M3 Q10) over S's `CheckpointStore` and L02's
 * blobs: before the run's first write to a path its bytes become a blob owned by the run
 * (`file_preimage`, so the blob outlives the write) and the path is recorded with its mode; after
 * each write the content's sha256 is recorded, which a rewind compares to detect a later user
 * edit. Only regular files and absent paths are recorded (a directory or a link is not restorable
 * by the preimage path). A run with a checkpoint of Git needs none of it. One in a project without
 * Git has no such checkpoint, and this is what protects the files there (ADR 0212).
 */
export function toolCheckpointsOf(
  k: Pick<Kernel, 'db'>,
  deps: { store: EngineRuns['checkpoints']; storage: Pick<Storage, 'blobs'>; workspace: Workspace },
): ToolCheckpoints {
  const held = k.db.conn
    .prepare("select 1 from checkpoints where run_id = ? and kind = 'git' limit 1")
    .pluck();
  const known = k.db.conn
    .prepare(
      `select 1 from file_preimages p join checkpoints c on c.id = p.checkpoint_id
        where c.run_id = ? and c.kind = 'preimage' and p.path = ?`,
    )
    .pluck();
  const recorded = (runId: string, path: string) => known.get(runId, path) !== undefined;
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  return {
    async before(runId, path) {
      if (held.get(runId) || recorded(runId, path)) return;
      const stat = await deps.workspace.lstat(path);
      if (stat && stat.kind !== 'file') return;
      const blobId = stat
        ? (
            await deps.storage.blobs.put(await deps.workspace.readFile(path), {
              kind: 'file_preimage',
              id: runId,
            })
          ).id
        : null;
      k.db.write((tx) =>
        deps.store.recordPreimage(tx, { runId, path, blobId, mode: stat ? stat.mode : null }),
      );
    },
    async after(runId, path) {
      if (!recorded(runId, path)) return;
      const stat = await deps.workspace.lstat(path);
      const sha = stat?.kind === 'file' ? sha256(await deps.workspace.readFile(path)) : null;
      k.db.write((tx) => deps.store.recordAfter(tx, { runId, path, sha256: sha }));
    },
  };
}

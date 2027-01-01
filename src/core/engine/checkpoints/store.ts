import { createHash } from 'node:crypto';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { CheckpointStore, RewindFiles } from '../runs/ports';

/**
 * Preimage checkpoints (L06 §2.6, §5.13; M3 Q10): one `preimage` checkpoint per run, opened at the
 * run's first file write; each path keeps the content before the run's first write to it and the
 * sha256 after its last write. `planRestore` computes the preimage restore of §5.13 step 4.
 */

function checkpointOf(ctx: EngineCtx, tx: WriteTx, runId: string): string {
  const found = tx.conn
    .prepare("select id from checkpoints where run_id = ? and kind = 'preimage'")
    .pluck()
    .get(runId) as string | undefined;
  if (found) return found;
  const run = tx.conn.prepare('select session_id from runs where id = ?').get(runId) as
    { session_id: string } | undefined;
  if (!run) throw new KodaError('run.not_found', { params: { id: runId } });
  const id = ctx.ids.next('chk');
  tx.conn
    .prepare(
      `insert into checkpoints (id, session_id, run_id, kind, status, created_at)
       values (?, ?, ?, 'preimage', 'ok', ?)`,
    )
    .run(id, run.session_id, runId, ctx.clock.now());
  return id;
}

export function createCheckpointStore(ctx: EngineCtx): CheckpointStore {
  return {
    recordPreimage(tx, input) {
      const checkpoint = checkpointOf(ctx, tx, input.runId);
      tx.conn
        .prepare(
          `insert into file_preimages (checkpoint_id, path, blob_id, mode) values (?, ?, ?, ?)
           on conflict (checkpoint_id, path) do nothing`,
        )
        .run(checkpoint, input.path, input.blobId, input.mode);
    },
    recordAfter(tx, input) {
      const checkpoint = checkpointOf(ctx, tx, input.runId);
      tx.conn
        .prepare('update file_preimages set after_sha256 = ? where checkpoint_id = ? and path = ?')
        .run(input.sha256, checkpoint, input.path);
    },
  };
}

export interface RestorePlan {
  checkpointId: string;
  lastCheckpointId: string;
  path: string;
  blobId: string | null;
  mode: number | null;
  expectedSha256: string | null;
}

/** §5.13 step 4, preimage case, over the given runs in the order given (oldest first). */
export function planRestore(tx: Pick<WriteTx, 'conn'>, runIds: readonly string[]): RestorePlan[] {
  const rows = tx.conn
    .prepare(
      `select p.checkpoint_id, p.path, p.blob_id, p.mode, p.after_sha256
         from file_preimages p
         join checkpoints c on c.id = p.checkpoint_id
         join json_each(?) j on j.value = c.run_id
        where c.status = 'ok'
        order by j.key`,
    )
    .all(JSON.stringify(runIds)) as {
    checkpoint_id: string;
    path: string;
    blob_id: string | null;
    mode: number | null;
    after_sha256: string | null;
  }[];
  const plan = new Map<string, RestorePlan>();
  for (const row of rows) {
    const known = plan.get(row.path);
    if (known) {
      known.expectedSha256 = row.after_sha256;
      known.lastCheckpointId = row.checkpoint_id;
    } else {
      plan.set(row.path, {
        checkpointId: row.checkpoint_id,
        lastCheckpointId: row.checkpoint_id,
        path: row.path,
        blobId: row.blob_id,
        mode: row.mode,
        expectedSha256: row.after_sha256,
      });
    }
  }
  return [...plan.values()];
}

const PREVIEW_LIMIT = 20;
const PARAM_LIMIT = 4096;

/** Only whole paths fit in the display parameter. A line break in a file name cannot add a row. */
function preview(paths: string[]) {
  const lines: string[] = [];
  let length = 0;
  for (const path of paths.slice(0, PREVIEW_LIMIT)) {
    const line = path.replaceAll('\n', '\\n').replaceAll('\r', '\\r');
    length += line.length + (lines.length ? 1 : 0);
    if (length > PARAM_LIMIT) break;
    lines.push(line);
  }
  return { count: paths.length, shown: lines.length, paths: lines.join('\n') };
}

/** Confirmations cover the full plan, including paths beyond the bounded preview and absent files. */
export async function reviewRestore(
  files: RewindFiles,
  plan: readonly RestorePlan[],
  input: {
    toMessageId: string;
    force?: boolean | undefined;
    expectedConflictDigest?: string | undefined;
  },
) {
  const hash = createHash('sha256').update(JSON.stringify(input.toMessageId));
  const current = new Map<string, string | null>();
  const conflicts: string[] = [];
  for (const item of [...plan].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const sha = await files.currentSha256(item.path);
    hash.update(JSON.stringify([item, sha]));
    current.set(item.path, sha);
    if (sha !== item.expectedSha256) conflicts.push(item.path);
  }
  const digest = hash.digest('hex');
  const changed =
    input.expectedConflictDigest !== undefined && input.expectedConflictDigest !== digest;
  if (changed || (conflicts.length > 0 && !input.force)) {
    throw new KodaError('rewind.conflict', { params: { ...preview(conflicts), digest } });
  }
  return current;
}

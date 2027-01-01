import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { fixture } from './fixture';
import { checkpoints } from './checkpoints';

type Kernel = Parameters<typeof fixture>[0] & { close(): void };

/** A checkout whose run start and end are captured around `change`. */
export async function checkpointCheckout(
  t: Kernel,
  { sessionId, runId }: { sessionId: string; runId: string },
  format: 'sha1' | 'sha256',
) {
  onTestFinished(() => t.close());
  const { deps, copy, root, git } = await fixture(t, format);
  const cp = checkpoints(deps, () => copy);
  const id = copy.worktreeId;
  const path = (name: string) => join(root, name);
  const write = (name: string, text: string) => writeFile(path(name), text);
  const read = (name: string) => readFile(path(name), 'utf8');
  async function capture(change: () => Promise<void>) {
    const start = await cp.createCheckpoint(id, { sessionId, label: 'run-start' });
    await change();
    const end = await cp.createCheckpoint(id, { sessionId, label: 'run-end' });
    t.db.write(({ conn }) =>
      conn
        .prepare(
          "insert into checkpoints(id,session_id,run_id,kind,worktree_id,ref,tree_sha,end_ref,end_tree_sha,status,created_at) values(?,?,?,'git',?,?,?,?,?,'ok',0)",
        )
        .run(
          t.ids.next('chk'),
          sessionId,
          runId,
          id,
          start.ref,
          start.treeSha,
          end.ref,
          end.treeSha,
        ),
    );
    const paths = await cp.changedPaths(id, start.treeSha, end.treeSha);
    return {
      paths,
      start,
      end,
      restore: (expectedConflictDigest?: string) =>
        cp.restoreCheckpoint(id, start.ref, {
          paths,
          force: expectedConflictDigest !== undefined,
          endTreeSha: end.treeSha,
          ...(expectedConflictDigest ? { expectedConflictDigest } : {}),
        }),
    };
  }
  const start = () => cp.createCheckpoint(id, { sessionId, label: 'run-start' });
  return { write, read, path, capture, start, git, deps, copy };
}

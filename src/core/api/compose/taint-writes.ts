import localPath from 'node:path';
import { KodaError } from '../../kernel';
import {
  changedFileDigests,
  hostFileDigests,
  rootsGuard,
  rulesOf,
  type Workspace,
} from '../../workspace';
import type { buildGuardrails } from './guardrails';
import type { Kernel } from './types';

/** L02 §5.3. Hashing runs entirely outside the short write transactions. */
const BATCH_SIZE = 500;

interface FileChange {
  path: string;
  sha256: string;
  from?: string;
}
type Policy = Pick<ReturnType<typeof buildGuardrails>, 'policy' | 'scope'>;

/** Undefined when no mark can change, so nobody has to read the files. */
function marksFor(k: Pick<Kernel, 'db'>, guardrails: Policy, runId: string, hostId: string | null) {
  const row = k.db.conn.prepare('select agent_id, session_id from runs where id = ?').get(runId) as
    { session_id: string; agent_id: string } | undefined;
  if (!row) throw new KodaError('db.conflict');
  const sessionId = row.session_id;
  const taint = guardrails.policy.taint;
  if (!taint.needsFingerprints(sessionId, hostId)) return undefined;
  const scope = guardrails.scope(runId, sessionId, row.agent_id);
  if (!scope) throw new KodaError('db.conflict');
  const guard = rootsGuard({
    readRoots: [],
    writeRoots: scope.write,
    denylist: scope.denylist,
    caseInsensitive: scope.caseInsensitive,
  });
  return {
    guard,
    /** Files that were read before an error count. */
    async write(found: AsyncIterable<FileChange> | Iterable<FileChange>): Promise<void> {
      const files: FileChange[] = [];
      const flush = () => {
        if (!files.length) return;
        k.db.write((tx) => taint.filesChanged({ sessionId, runId, hostId, files }, tx));
        files.length = 0;
      };
      try {
        for await (const file of found) {
          files.push(file);
          if (files.length === BATCH_SIZE) flush();
        }
      } finally {
        flush();
      }
    },
  };
}

/** The same file marks follow a native move or an observed shell write (L09 §5.15). */
export async function trackFileChanges(
  k: Pick<Kernel, 'db'>,
  guardrails: Policy,
  runId: string,
  paths: readonly string[],
  /** Without a workspace, the files are of this computer. */
  { move, workspace }: { move?: { from: string; to: string }; workspace?: Workspace } = {},
): Promise<void> {
  if (paths.length === 0) return;
  const host = workspace?.target.kind === 'host' ? workspace.target.hostId : null;
  const marks = marksFor(k, guardrails, runId, host);
  if (!marks) return;
  const { join, relative } = host === null || !move ? localPath : rulesOf(move.to);
  // The workspace of a host looks at the scope of the run itself.
  const digests =
    workspace && host !== null
      ? hostFileDigests(workspace, paths, !!move)
      : changedFileDigests(paths, marks.guard, !!move);
  await marks.write(
    (async function* () {
      for await (const file of digests)
        yield move ? { ...file, from: join(move.from, relative(move.to, file.path)) } : file;
    })(),
  );
}

/** What a command changed on a host, which the host itself looks up (L24b §5.7). */
export async function trackHostChanges(
  k: Pick<Kernel, 'db'>,
  guardrails: Policy,
  { runId, hostId }: { runId: string; hostId: string },
  changed: () => Promise<readonly FileChange[]>,
): Promise<void> {
  const marks = marksFor(k, guardrails, runId, hostId);
  if (!marks) return;
  const files = await changed();
  await marks.write(files.filter(({ path }) => marks.guard(path, 'write') === 'ok'));
}

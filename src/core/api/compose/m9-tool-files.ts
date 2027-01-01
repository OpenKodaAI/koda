import { lstat } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { extname, join } from 'node:path';
import { blockTarget, confined, runRoot, type ArtifactsModule } from '../../artifacts';
import type { DownloadSink, UploadFiles } from '../../computer';
import type { TaintStore } from '../../guardrails';
import { isKodaError, KodaError } from '../../kernel';
import { sha256Hex } from '../../workspace';
import type { Kernel } from './types';

const FOLDER = 'downloads';
const MAX_NAME_BYTES = 200;

interface RunRow {
  conversationId: string;
  title: string | null;
  source: string;
}

export interface ToolFileDeps {
  artifacts: Pick<ArtifactsModule, 'create' | 'blockSource'>;
  outputDir(agentId: string): string | undefined;
  readBlob(id: string, limit: number): Promise<Uint8Array>;
  taint: Pick<TaintStore, 'markFile' | 'fileMarked'>;
}

/**
 * The name that a server gave, as a name of one file that each system takes: no folder, no control
 * character, no device name of Windows, and not longer than a file system allows.
 */
export function cleanName(suggested: string): string {
  const last = suggested.normalize('NFC').split(/[\\/]/).at(-1) ?? '';
  const safe = last
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[<>:"|?*~$]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const extension = extname(safe).slice(0, 20);
  let stem = safe.slice(0, safe.length - extname(safe).length);
  while (Buffer.byteLength(stem + extension) > MAX_NAME_BYTES)
    stem = [...stem].slice(0, -1).join('');
  const name = `${stem.trimEnd() || 'download'}${extension}`;
  try {
    confined('/', name);
    return name;
  } catch {
    // `CON`, `NUL.txt`, and a name that the output folder leaves out.
    return `download-${name.replace(/[^\w.-]/g, '_')}`;
  }
}

const numbered = (name: string, n: number) => {
  const extension = extname(name);
  return n === 1
    ? name
    : `${name.slice(0, name.length - extension.length)} (${String(n)})${extension}`;
};

/** Downloads go into the folder of the run, as tainted artifacts (L23 §5.1, L14). */
export function createDownloadSink(k: Kernel, deps: ToolFileDeps): DownloadSink {
  const runOf = k.db.conn.prepare<[string], RunRow>(
    `SELECT r.conversation_id AS conversationId, c.title, r.instruction_source AS source
       FROM runs r JOIN conversations c ON c.id = r.conversation_id WHERE r.id = ?`,
  );
  const outputHash = k.db.conn.prepare<[string], { path: string; hash: string }>(
    'SELECT path, content_hash AS hash FROM artifacts WHERE id = ?',
  );
  /** Names that a download of this moment has already. */
  const taken = new Set<string>();

  async function free(folder: string, name: string): Promise<string> {
    for (let n = 1; n < 1_000; n += 1) {
      const path = join(folder, numbered(name, n));
      const key = path.toLowerCase();
      if (taken.has(key)) continue;
      taken.add(key);
      const there = await lstat(path).catch(
        (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
      );
      if (there === false) return numbered(name, n);
      taken.delete(key);
    }
    throw new KodaError('browser.download_failed');
  }

  return {
    async save({ actor, suggestedName, content, maxBytes }) {
      const run = runOf.get(actor.runId);
      const output = deps.outputDir(actor.agentId);
      if (!run || !output) throw new KodaError('artifact.path_forbidden');
      const bytes = await buffer(content);
      if (bytes.length > maxBytes) throw new KodaError('browser.download_too_large');
      const place = { external: run.source === 'external', conversationId: run.conversationId };
      const folder = join(runRoot(output, { runId: actor.runId, ...place }), FOLDER);
      const name = await free(folder, cleanName(suggestedName));
      try {
        const artifact = await deps.artifacts.create({
          agentId: actor.agentId,
          runId: actor.runId,
          ...place,
          ...(run.title ? { conversationLabel: run.title } : {}),
          title: name,
          path: `${FOLDER}/${name}`,
          content: bytes,
        });
        const file = outputHash.get(artifact.id);
        if (!file) throw new KodaError('browser.download_failed');
        const sha256 = sha256Hex(bytes);
        const { runId, sessionId } = actor;
        // The browser is here, and so is the file, wherever the run works (L23 §5.11).
        const hostId = null;
        k.db.write((tx) =>
          deps.taint.markFile({ path: file.path, sha256, runId, sessionId, hostId }, tx),
        );
        // The model hears of the file only when every later reader knows where it is from.
        if (!deps.taint.fileMarked(file.path, hostId, sha256))
          throw new KodaError('browser.download_failed');
        return { artifactId: artifact.id, path: `${FOLDER}/${name}` };
      } catch (error) {
        if (isKodaError(error) && error.code === 'artifact.path_forbidden')
          throw new KodaError('browser.download_failed', {
            detail: `Koda does not keep a file of this kind (${extname(name) || 'no ending'}). Nothing was saved.`,
          });
        throw error;
      } finally {
        taken.delete(join(folder, name).toLowerCase());
      }
    },
  };
}

/** What a run may give to a page: its own artifacts and the files of its conversation. */
export function createUploadFiles(k: Kernel, deps: ToolFileDeps): UploadFiles {
  const attached = k.db.conn.prepare<
    [string, number, string, string],
    { blobId: string; name: string; mime: string; size: number }
  >(
    `SELECT a.blob_id AS blobId, a.name, a.mime, a.size_bytes AS size
       FROM message_attachments a JOIN messages m ON m.id = a.message_id
       JOIN runs r ON r.conversation_id = m.conversation_id
      WHERE a.message_id = ? AND a.ord = ? AND r.id = ? AND r.agent_id = ?
        AND m.status NOT IN ('deleted', 'superseded') AND m.branch = 'current'`,
  );
  return {
    async artifact({ agentId, sessionId, runId, signal }, id, maxBytes) {
      const owner = { agentId, sessionId, runId, outputDir: deps.outputDir(agentId) ?? '' };
      const target = blockTarget(k.db, owner, id);
      if (!target) throw new KodaError('artifact.not_found');
      if (target.size > maxBytes) throw new KodaError('upload.too_large');
      // Reads the file itself. A link and a file that changed since are refused there.
      const source = await deps.artifacts.blockSource(owner, target, maxBytes);
      signal.throwIfAborted();
      if (!source.bytes) throw new KodaError('artifact.not_found');
      return { name: source.name, mime: source.mime, bytes: source.bytes };
    },
    async attachment({ runId, agentId, signal }, { messageId, ord }, maxBytes) {
      const file = attached.get(messageId, ord, runId, agentId);
      if (!file) throw new KodaError('upload.not_found');
      if (file.size > maxBytes) throw new KodaError('upload.too_large');
      const bytes = await deps.readBlob(file.blobId, maxBytes);
      signal.throwIfAborted();
      return { name: file.name, mime: file.mime, bytes };
    },
  };
}

import { createHash } from 'node:crypto';
import { KodaError } from '../../kernel';
import { insideGitDir, scopeError } from '../../workspace';
import type { WorkspaceStat } from '../../workspace';
import type { FileMedia } from './media';
import type { OutputOwner } from './output';
import type { ResultStore } from '../result-store/result-store';
import type { ToolTaint } from '../ports';
import { GROUP_TIMEOUTS, DEFAULT_MAX_RESULT_TOKENS, type ToolCtx } from '../registry/spec';

/** Shared parts of the file tools (L08 §5.10 "Files"). */

/**
 * What each session last read of a file (L08 §5.10 `write_file`): an overwrite needs a read of
 * the file after its current mtime. In memory: after a Core restart the agent reads again.
 */
export interface ReadLedger {
  record(sessionId: string, realPath: string, mtimeMs: number): void;
  readAt(sessionId: string, realPath: string): number | null;
  forget(sessionId: string): void;
}

/** Bounds of the in-memory ledger (adv-m3 tools #24): oldest entries are dropped first. */
export const LEDGER_FILES_PER_SESSION = 5_000;
export const LEDGER_SESSIONS = 200;

export function createReadLedger(): ReadLedger {
  const sessions = new Map<string, Map<string, number>>();
  return {
    record(sessionId, realPath, mtimeMs) {
      const files = sessions.get(sessionId) ?? new Map<string, number>();
      // Most recent last: a dropped entry only means a fresh read_file before an overwrite.
      files.delete(realPath);
      files.set(realPath, mtimeMs);
      if (files.size > LEDGER_FILES_PER_SESSION) {
        const oldest = files.keys().next().value;
        if (oldest !== undefined) files.delete(oldest);
      }
      sessions.delete(sessionId);
      sessions.set(sessionId, files);
      if (sessions.size > LEDGER_SESSIONS) {
        const oldest = sessions.keys().next().value;
        if (oldest !== undefined) sessions.delete(oldest);
      }
    },
    readAt: (sessionId, realPath) => sessions.get(sessionId)?.get(realPath) ?? null,
    forget: (sessionId) => void sessions.delete(sessionId),
  };
}

export interface FileToolDeps {
  ledger: ReadLedger;
  output?: () => OutputOwner | undefined;
  media?: () => FileMedia | undefined;
  results: ResultStore;
  taint: Pick<ToolTaint, 'fileTainted' | 'fileWritten' | 'pathMoved'>;
}

/** Tells G a file tool wrote `realPath` with `bytes` (L09 §5.15 effect 5). */
export function recordWrite(deps: FileToolDeps, ctx: ToolCtx, realPath: string, bytes: Uint8Array) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const { sessionId, runId, scope } = ctx;
  deps.taint.fileWritten?.({ sessionId, runId, hostId: scope.hostId, realPath, sha256 });
}

export const FILE_BASE = {
  group: 'files' as const,
  origin: 'native' as const,
  timeout: GROUP_TIMEOUTS.files,
  maxResultTokens: DEFAULT_MAX_RESULT_TOKENS,
  deferred: false,
  available: () => true,
};

/** Resolves against the working root (L09 §5.9 steps 1–3); writes never touch `.git`. */
export async function resolveFor(ctx: ToolCtx, path: string, access: 'read' | 'write') {
  const resolved = await ctx.scope.resolvePath(path, access);
  if (access === 'write' && insideGitDir(resolved.real)) {
    throw scopeError('git_internal', resolved.real);
  }
  return resolved;
}

export async function assertEntry(
  ctx: ToolCtx,
  entry: { path: string; stat: WorkspaceStat | null },
) {
  const stat = await ctx.scope.workspace.lstat(entry.path);
  if (
    stat?.dev !== entry.stat?.dev ||
    stat?.ino !== entry.stat?.ino ||
    stat?.size !== entry.stat?.size ||
    stat?.mtimeMs !== entry.stat?.mtimeMs
  )
    throw new KodaError('tool.stale_file');
}

export function tooLarge(detail: string): KodaError {
  return new KodaError('tool.invalid_input', { params: { reason: 'too_large' }, detail });
}

export const utf8 = new TextEncoder();

/** True when the first 8 KB hold a NUL byte or are not valid UTF-8. */
export function looksBinary(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, safeEnd(head)));
    return false;
  } catch {
    return true;
  }
}

/** Cut before a trailing partial UTF-8 sequence so a slice does not look binary. */
function safeEnd(bytes: Uint8Array): number {
  const end = bytes.length;
  for (let back = 1; back <= 3 && end - back >= 0; back += 1) {
    const b = bytes[end - back] ?? 0;
    if ((b & 0xc0) === 0xc0) return end - back;
    if ((b & 0x80) === 0) return end;
  }
  return end;
}

export function lineCount(text: string): number {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

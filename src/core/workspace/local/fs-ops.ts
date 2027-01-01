import { createHash } from 'node:crypto';
import { constants, promises as fsp } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { KodaError } from '../../kernel';
import { checkVersion, requireReadable } from './review';
import { assertInScope } from '../guard';
import type { WorkspaceFile, WorkspaceStat } from '../ports';
import {
  fsFailure,
  lstatOrNull,
  openVerified,
  recheckDir,
  scopeRace,
  toStat,
  withDir,
  type FsEnv,
} from './verified';

/** File reads and writes of `LocalWorkspace` (L08 §5.7; L09 §5.9 steps 4–5). */

const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_RDONLY } = constants;
/** Opening a FIFO for reading must not wait for a writer (absent on Windows: 0). */
const O_NONBLOCK = (constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0;

/**
 * The most a whole-file read loads into memory (adv-m3 tools #8). Larger files are read by range
 * (`read_file` pages them by lines); a whole read of one fails `tool.invalid_input` `too_large`.
 */
export const MAX_WHOLE_READ_BYTES = 64 * 1024 * 1024;

export interface WriteEnv extends FsEnv {
  /** Fresh suffix for temp files (injected randomness, AGENTS.md rule 4). */
  token(): string;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function readFileVerified(
  env: FsEnv,
  path: string,
  range?: { offset: number; length: number },
): Promise<{ bytes: Uint8Array; stat: WorkspaceStat }> {
  // Non-blocking open, then a regular file only: a FIFO or device would block a libuv thread
  // forever (adv-m3 tools #8).
  const v = await openVerified(env, path, 'read', O_RDONLY | O_NONBLOCK);
  try {
    if (v.stat.isDirectory()) {
      throw new KodaError('tool.invalid_input', {
        params: { reason: 'EISDIR' },
        detail: basename(path),
      });
    }
    if (!v.stat.isFile()) {
      throw new KodaError('tool.invalid_input', {
        params: { reason: 'not_regular_file' },
        detail: basename(path),
      });
    }
    requireReadable(env.review, v);
    if (!range) {
      if (v.stat.size > MAX_WHOLE_READ_BYTES) {
        throw new KodaError('tool.invalid_input', {
          params: { reason: 'too_large' },
          detail: `${basename(path)}: ${v.stat.size} bytes`,
        });
      }
      // Bounded by the size seen at open: a file that grows meanwhile is not read past it.
      const buffer = Buffer.alloc(v.stat.size);
      let at = 0;
      while (at < buffer.length) {
        const { bytesRead } = await v.fh.read(buffer, at, buffer.length - at, at);
        if (bytesRead === 0) break;
        at += bytesRead;
      }
      await checkVersion(env.review, v);
      return { bytes: new Uint8Array(buffer.subarray(0, at)), stat: toStat(v.stat) };
    }
    const length = Math.max(0, Math.min(range.length, v.stat.size - range.offset));
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await v.fh.read(buffer, 0, length, range.offset);
    await checkVersion(env.review, v);
    return { bytes: new Uint8Array(buffer.subarray(0, bytesRead)), stat: toStat(v.stat) };
  } finally {
    await v.fh.close();
  }
}

export async function readOrNull(env: FsEnv, path: string): Promise<WorkspaceFile | null> {
  try {
    const { bytes, stat } = await readFileVerified(env, path);
    return { path, bytes, mode: stat.mode, sha256: sha256Hex(bytes) };
  } catch (error) {
    if (error instanceof KodaError && error.code === 'fs.not_found') return null;
    throw error;
  }
}

function stale(path: string): KodaError {
  return new KodaError('tool.stale_file', { detail: basename(path) });
}

// A save dialog authorizes one destination. Do not replace a different file that
// appeared there while a large export was streaming.
async function targetVersion(path: string) {
  try {
    const stat = await fsp.lstat(path, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw scopeRace(path);
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Step 5: `O_EXCL` temp in the same directory, fsync, re-verify the directory, rename. */
export async function writeAtomic(
  env: WriteEnv,
  path: string,
  data: Uint8Array | AsyncIterable<Uint8Array>,
  opts: { expectSha256?: string; expectMtimeMs?: number; mode?: number; beforeCommit?(): void },
): Promise<WorkspaceStat> {
  const name = basename(path);
  return withDir(env, dirname(path), 'write', async (dir) => {
    assertInScope(env.guard, join(dir.real, name), 'write');
    const target = join(dir.ref, name);
    const version = opts.beforeCommit ? await targetVersion(target) : undefined;
    const existing = await lstatOrNull(target);
    if (existing?.isSymbolicLink()) throw scopeRace(path);
    if (existing?.isDirectory())
      throw fsFailure(Object.assign(new Error(), { code: 'EISDIR' }), path);
    if (opts.expectMtimeMs !== undefined || opts.expectSha256 !== undefined) {
      if (!existing) throw stale(path);
      if (opts.expectMtimeMs !== undefined && Math.trunc(existing.mtimeMs) !== opts.expectMtimeMs)
        throw stale(path);
      if (opts.expectSha256 !== undefined) {
        const current = await readFileVerified(env, join(dirname(path), name));
        if (sha256Hex(current.bytes) !== opts.expectSha256) throw stale(path);
      }
    }
    const mode = opts.mode ?? (existing ? existing.mode & 0o777 : 0o644);
    const tmp = join(dir.ref, `.${name}.${env.token()}.koda-tmp`);
    const fh = await fsp
      .open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode)
      .catch((error) => {
        throw fsFailure(error, path);
      });
    try {
      try {
        await fh.writeFile(data);
        await fh.sync();
      } finally {
        await fh.close();
      }
      if (version !== undefined && version !== (await targetVersion(target))) throw stale(path);
      await recheckDir(env, dir, 'write');
      assertInScope(env.guard, join(dir.real, name), 'write');
      opts.beforeCommit?.();
      await fsp.rename(tmp, target);
    } catch (error) {
      await fsp.rm(tmp, { force: true });
      throw fsFailure(error, path);
    }
    return toStat(await fsp.lstat(target));
  });
}

/** Creates the missing components of `path` one at a time, each under a verified parent. */
export async function mkdirVerified(env: FsEnv, path: string): Promise<void> {
  const missing: string[] = [];
  let current = path;
  for (;;) {
    const st = await lstatOrNull(current);
    if (st) {
      if (!st.isDirectory())
        throw fsFailure(Object.assign(new Error(), { code: 'ENOTDIR' }), current);
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    missing.push(basename(current));
    current = parent;
  }
  for (const part of missing.reverse()) {
    await withDir(env, current, 'write', async (dir) => {
      assertInScope(env.guard, join(dir.real, part), 'write');
      try {
        await fsp.mkdir(join(dir.ref, part), 0o755);
      } catch (error) {
        throw fsFailure(error, join(current, part));
      }
    });
    current = join(current, part);
    await withDir(env, current, 'write', () => Promise.resolve());
  }
}

import type { Stats } from 'node:fs';
import { lstat, realpath, mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../kernel';
import { fingerprintOf, isWithin } from '../workspace';
import { safeName } from './file-types';
import type { ArtifactDeps, ArtifactFile, ArtifactRootProof, ArtifactRun } from './ports';
import type { Row } from './rows';

const ignored = new Set(['node_modules', 'dist', 'build', 'target', 'venv', '__pycache__']);
export function skipName(part: string) {
  return (
    part.startsWith('.') ||
    ignored.has(part.toLowerCase()) ||
    /^~\$|\.(?:tmp|crdownload)$/i.test(part)
  );
}
export function forbidden(): never {
  throw new KodaError('artifact.path_forbidden');
}
export const isMissing = (err: unknown) =>
  err instanceof Error && 'code' in err && (err.code === 'ENOENT' || err.code === 'fs.not_found');

export function sameOutput(current: string | undefined, policyRoot: string, separator = sep) {
  // Resolved Windows policy roots use forward slashes. Backslashes in POSIX names are literal.
  return current === policyRoot || current?.replaceAll(separator, '/') === policyRoot;
}

export function relativePath(root: string, path: string) {
  const name = relative(root, path);
  if (!name || isAbsolute(name) || !isWithin(path, root) || name.split(sep).includes('..'))
    forbidden();
  return name.split(sep).join('/');
}
export function confined(root: string, path: string) {
  const parts = path.split(/[\\/]/);
  if (!parts.length || parts.some((part) => !safeName(part) || skipName(part))) forbidden();
  return join(root, ...parts);
}
export function runRoot(root: string, run: ArtifactRun) {
  if (!run.external) return root;
  if (!isId('cnv', run.conversationId)) forbidden();
  return join(root, 'external', run.conversationId);
}

export const fileKey = (s: Stats) => (s.ino ? `${s.dev}:${s.ino}` : null);
export interface Root {
  path: string;
  key: string;
}
export const proof = (row: Row, root: Root): ArtifactRootProof => ({
  artifactId: row.id,
  agentId: row.agent_id,
  root: root.path,
  rootKey: root.key,
  fileKey: row.file_key,
  path: row.path,
  hash: row.content_hash,
});
function previousRoot(deps: ArtifactDeps, path: string, previous?: Row) {
  const key = previous?.registered_root_key;
  const tag = previous?.registered_proof;
  if (!previous || !key || !tag || !deps.authority.accepts(proof(previous, { path, key }), tag))
    forbidden();
}
async function inspectRoot(deps: ArtifactDeps, path: string) {
  return deps.files.withDirectory(path, path, 'read', async (v, check) => {
    if (v.real !== path || !v.stat.isDirectory()) forbidden();
    await check();
    return { path, key: fileKey(v.stat) ?? '' };
  });
}

// The configured spelling can identify absent rows but never authorizes opening a file.
export function scanLocation(deps: ArtifactDeps, id: string) {
  return deps.agents.output(id) ?? deps.agents.configuredOutput?.(id);
}

export function watchedRoot(deps: ArtifactDeps, path: string) {
  if (!isAbsolute(path)) forbidden();
  return inspectRoot(deps, path).catch((error) => {
    if (isMissing(error)) return undefined;
    return forbidden();
  });
}

export function checkRegisteredFile(deps: ArtifactDeps, row: Row, root: Root, stat: Stats) {
  if (root.path === deps.agents.output(row.agent_id)) return;
  if (!row.file_key || fileKey(stat) !== row.file_key) forbidden();
}

export async function rootFor(deps: ArtifactDeps, id: string, previous?: Row): Promise<Root> {
  const current = deps.agents.output(id);
  const path = previous?.registered_root ?? current;
  if (!path || !isAbsolute(path) || previous?.host_id) forbidden();
  const old = path !== current;
  if (old) previousRoot(deps, path, previous);
  const root = await inspectRoot(deps, path).catch(forbidden);
  if (old && root.key !== previous?.registered_root_key) forbidden();
  return root;
}
export async function directories(
  deps: Pick<ArtifactDeps, 'files'>,
  root: string,
  parts: readonly string[],
) {
  let current = root;
  for (const part of parts) {
    if (!safeName(part)) forbidden();
    const parent = current;
    await deps.files
      .withDirectory(root, parent, 'write', async (dir, check) => {
        if (dir.real !== parent) forbidden();
        await check();
        const next = join(dir.ref, part);
        try {
          await mkdir(next, { mode: 0o700 });
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
        }
        if (!(await lstat(next)).isDirectory()) forbidden();
      })
      .catch(forbidden);
    current = join(parent, part);
  }
  return current;
}

export function sameFile(initial: Stats, stat: Stats) {
  return (
    stat.isFile() &&
    stat.nlink === 1 &&
    initial.dev === stat.dev &&
    initial.ino === stat.ino &&
    initial.size === stat.size &&
    initial.ctimeMs === stat.ctimeMs &&
    initial.mtimeMs === stat.mtimeMs
  );
}
export async function recheck(deps: ArtifactDeps, file: ArtifactFile, hash?: string) {
  const now = await file.fh.stat();
  if (
    !sameFile(file.stat, now) ||
    !sameFile(now, await lstat(file.real)) ||
    (await realpath(file.real)) !== file.real
  )
    forbidden();
  const allowed = deps.files.review(file.real, now);
  if (allowed === 'deny') forbidden();
  if (
    typeof allowed === 'object' &&
    allowed.fingerprint !== (hash ?? (await fingerprintOf(file.fh)))
  )
    forbidden();
}
export async function withFile<T>(
  deps: ArtifactDeps,
  root: string,
  path: string,
  run: (file: ArtifactFile) => Promise<T>,
  access: 'read' | 'write' = 'read',
) {
  relativePath(root, path);
  const file = await deps.files.openFile(root, path, access);
  try {
    if (file.real !== path || !file.stat.isFile() || file.stat.nlink !== 1) forbidden();
    await recheck(deps, file);
    return await run(file);
  } finally {
    await file.fh.close();
  }
}
export async function readBytes(file: ArtifactFile, limit: number) {
  const size = Math.min(limit, file.stat.size);
  const bytes = Buffer.alloc(size);
  for (let n = 0; n < size;) {
    const result = await file.fh.read(bytes, n, size - n, n);
    if (!result.bytesRead) forbidden();
    n += result.bytesRead;
  }
  return bytes;
}

import { posix } from 'node:path';
import { KodaError } from '../../kernel';
import type { HostDriver, HostFiles, HostNative } from '../../hosts';
import { assertInScope } from '../guard';
import { scopeRace } from '../local/verified';
import { makeFolder, makeFolders, passing } from './file-ops';
import { eachFolder } from './list';
import {
  folderAt,
  hostFailure,
  locate,
  missing,
  realpathOf,
  recheck,
  rulesOf,
  taken,
  wrongKind,
  type HostFilesEnv,
} from './paths';

/** Moves, copies, links and the trash of a host (L08 §5.7, L24b §5.5). */

const META = '.koda-trash.json';
/** Deeper than any path of 4,096 characters. */
const ALL = 4_096;

/** Runs a small program of the host to its end. Its words are for the failure only. */
async function command(driver: HostDriver, argv: readonly string[], path: string): Promise<void> {
  const channel = await driver.run({ argv, cwd: '/', env: {} }, { class: 'short' });
  channel.stdout.resume();
  channel.stderr.resume();
  const { code } = await channel.exited;
  if (code !== 0) throw hostFailure(Object.assign(new Error('EIO'), { code: 'EIO' }), path);
}

export async function move(
  env: HostFilesEnv,
  from: string,
  to: string,
  overwrite: boolean,
): Promise<void> {
  const { files } = await env.driver();
  const [source, target] = await Promise.all([
    locate(env, files, from, 'write', 'keep'),
    locate(env, files, to, 'write', 'keep'),
  ]);
  if (!source.stat) throw missing(from);
  if (target.stat && !overwrite) throw taken(to);
  await recheck(files, source);
  await recheck(files, target);
  try {
    if (overwrite) await files.replace(source.path, target.path);
    else await files.rename(source.path, target.path);
  } catch (error) {
    throw hostFailure(error, to);
  }
}

/** The regular bytes below a folder. One that changes meanwhile has no size. */
export async function measureTree(env: HostFilesEnv, path: string, signal: AbortSignal) {
  if (signal.aborted) throw new KodaError('rpc.cancelled');
  const { files } = await env.driver(signal);
  const base = await folderAt(env, files, path, 'write');
  const seen = new Map<string, number>();
  let total = 0;
  try {
    await eachFolder(files, base, {
      depth: ALL,
      signal,
      visit(folder, entries) {
        const next: string[] = [];
        assertInScope(env.guard, rulesOf(base).join(base, folder), 'write');
        for (const { name, kind, size, mtimeMs } of entries) {
          if (kind === 'file') total += size;
          else if (kind === 'dir') {
            next.push(name);
            seen.set(posix.join(folder, name), mtimeMs);
          }
        }
        return next;
      },
    });
    for (const [folder, before] of seen) {
      signal.throwIfAborted();
      const now = await files.lstat(rulesOf(base).join(base, folder));
      if (now?.kind !== 'dir' || now.mtimeMs !== before) throw scopeRace(path);
    }
  } catch (error) {
    if (signal.aborted) throw new KodaError('rpc.cancelled');
    throw hostFailure(error, path);
  }
  return total;
}

/**
 * Every path of a tree, checked on both sides before the host copies it. `cp` writes through a link
 * that has the name of a file, so what is there already must be of the same kind (R5317).
 */
async function checkCopy(env: HostFilesEnv, files: HostFiles, from: string, to: string) {
  await eachFolder(files, from, {
    depth: ALL,
    async visit(folder, entries) {
      const target = rulesOf(to).join(to, folder);
      const old = (await files.lstat(target)) ? await files.list(target) : [];
      const kinds = new Map(old.map(({ name, kind }) => [name, kind]));
      const next: string[] = [];
      for (const { name, kind } of entries) {
        const path = posix.join(folder, name);
        assertInScope(env.guard, rulesOf(from).join(from, path), 'read');
        assertInScope(env.guard, rulesOf(to).join(to, path), 'write');
        const there = kinds.get(name);
        if (there === 'symlink') throw scopeRace(rulesOf(to).join(to, path));
        if (there && (there !== kind || kind === 'other')) throw taken(rulesOf(to).join(to, path));
        if (kind === 'dir') next.push(name);
      }
      return next;
    },
  });
}

/** What is in one folder, into another one that may hold the same names already. */
async function copyInto(
  env: HostFilesEnv,
  driver: HostDriver,
  native: HostNative,
  from: string,
  to: string,
): Promise<void> {
  const { files } = driver;
  const rules = rulesOf(to);
  for (const { name, kind } of await files.list(from)) {
    const [source, target] = [rules.join(from, name), rules.join(to, name)];
    try {
      const old = await files.lstat(target);
      if (!old) await native.copy(source, target);
      else if (kind === 'dir' && old.kind === 'dir')
        await copyInto(env, driver, native, source, target);
      else if (kind !== 'file' || old.kind !== 'file') throw taken(target);
      else {
        const temporary = `${target}.koda-tmp-${env.token()}`;
        await passing(env, files, temporary, async () => {
          await native.copy(source, temporary);
          await files.replace(temporary, target);
        });
      }
    } catch (error) {
      throw hostFailure(error, target);
    }
  }
}

/** The host copies by itself, so no byte crosses the link. A link is copied as a link. */
export async function copy(
  env: HostFilesEnv,
  from: string,
  to: string,
  opts: { recursive: boolean; overwrite: boolean },
): Promise<void> {
  const driver = await env.driver();
  const { files } = driver;
  const source = await locate(env, files, from, 'read', 'keep');
  if (!source.stat) throw missing(from);
  const target = await locate(env, files, to, 'write', 'keep').catch((error: unknown) => {
    // A folder may be copied to a place whose parents are not there yet.
    if (error instanceof KodaError && error.code === 'fs.not_found') return null;
    throw error;
  });
  if (target?.stat && !opts.overwrite) throw taken(to);
  if (source.stat.kind === 'symlink') {
    await symlink(env, await files.readLink(source.path), to);
    return;
  }
  if (source.stat.kind === 'dir') {
    if (!opts.recursive) throw wrongKind('EISDIR', from);
    await makeFolders(env, to);
    const folder = await folderAt(env, files, to, 'write');
    await checkCopy(env, files, source.path, folder);
    if (driver.native) await copyInto(env, driver, driver.native, source.path, folder);
    else await command(driver, ['cp', '-pRP', '--', `${source.path}/.`, folder], to);
    return;
  }
  if (source.stat.kind !== 'file' || !target)
    throw missing(source.stat.kind === 'file' ? to : from);
  if (target.stat?.kind === 'symlink') throw scopeRace(to);
  if (target.stat?.kind === 'dir') throw wrongKind('EISDIR', to);
  // Beside the target first: nobody may see half a file, and another name of it keeps its bytes.
  const temporary = `${target.path}.koda-tmp-${env.token()}`;
  await passing(env, files, temporary, async () => {
    if (driver.native) await driver.native.copy(source.path, temporary);
    else await command(driver, ['cp', '-pP', '--', source.path, temporary], to);
    await recheck(files, target);
    await files.replace(temporary, target.path);
  }).catch((error: unknown) => {
    throw hostFailure(error, to);
  });
}

/** A link whose target stays inside the write scope. */
export async function symlink(env: HostFilesEnv, target: string, path: string): Promise<void> {
  const driver = await env.driver();
  const rules = rulesOf(path);
  const leads = await realpathOf(driver.files, rules.resolve(rules.dirname(path), target));
  assertInScope(env.guard, leads, 'write');
  const at = await locate(env, driver.files, path, 'write', 'keep');
  if (at.stat) throw taken(path);
  if (!driver.native) return command(driver, ['ln', '-s', '--', target, at.path], path);
  await driver.native.link(target, at.path).catch((error: unknown) => {
    throw hostFailure(error, path);
  });
}

/** How many files, folders and links there are, this one included. */
async function count(files: HostFiles, path: string): Promise<number> {
  let total = 1;
  await eachFolder(files, path, {
    depth: ALL,
    unreadable: () => undefined,
    visit(_, entries) {
      total += entries.length;
      return entries.filter(({ kind }) => kind === 'dir').map(({ name }) => name);
    },
  });
  return total;
}

/** `<trash>/<runId>/<time>-<token>/<name>` on the host itself (L08 AC 9). */
export async function moveToTrash(env: HostFilesEnv, path: string, runId: string) {
  const driver = await env.driver();
  const { files, trash } = driver;
  const at = await locate(env, files, path, 'write', 'keep');
  if (!at.stat) throw missing(path);
  const total = at.stat.kind === 'dir' ? await count(files, at.path) : 1;
  const rules = rulesOf(trash);
  const group = rules.join(trash, runId.replace(/[^A-Za-z0-9_-]/g, '_'));
  const entry = rules.join(group, `${env.now()}-${env.token()}`);
  const trashPath = rules.join(entry, rules.basename(path));
  if (!(await files.lstat(group))) await makeFolder(files, group, 0o700).catch(() => undefined);
  try {
    await files.mkdir(entry, 0o700);
    const meta = JSON.stringify({ original: at.path, trashedAt: env.now() });
    await files.create(rules.join(entry, META), Buffer.from(meta), 0o600);
    await recheck(files, at);
    await files.rename(at.path, trashPath).catch((error: unknown) => {
      // The trash can be on another disk, and the protocol does not say so. A Windows host moves
      // between disks by itself.
      if (driver.native || (error as { code?: unknown }).code !== 'EIO') throw error;
      return command(driver, ['mv', '--', at.path, trashPath], path);
    });
  } catch (error) {
    throw hostFailure(error, path);
  }
  return { trashPath, count: total };
}

import { lstatSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { KodaError } from '../kernel';
import type { ArchiveFile } from '../storage';
import { authenticate } from './cli-ownership';
import { manifestStamp, stamp, verified, type Verified } from './cli-ready';
import { checkouts, drop, reinstate, retake, update, type Checkout } from './cli-store';
import { discard, expected, inspect, matchesContents, publish, stage } from './cli-tree';
import { preserve, retire, type Reader } from './external';
import { read, type Context, type Row } from './records';

export interface Demand {
  row: Row;
  readers: Reader[];
}

export function warn(ctx: Context, readers: Reader[]) {
  ctx.logger.warn('Skill materialization failed.');
  for (const r of readers) ctx.cli?.warn(r.sessionId, 'skills.materialize_failed', r.agentId);
}

function unchanged(
  dir: string,
  names: string[],
  expectedStamp: string,
  files?: readonly ArchiveFile[],
) {
  try {
    if (manifestStamp(dir, names) !== expectedStamp) return false;
    return !files || (matchesContents(dir, files) && manifestStamp(dir, names) === expectedStamp);
  } catch {
    return false;
  }
}

async function cleanCandidate(
  ctx: Context,
  old: Checkout,
  safe: string,
  names: string[],
  before: string | undefined,
) {
  if (!before) return;
  const retired = await inspect(ctx, old, safe);
  if (!retired) throw new KodaError('db.conflict');
  if (retired.digest !== old.treeHash || !unchanged(safe, names, before)) return;
  return { before, files: retired.files };
}

async function remove(ctx: Context, old: Checkout, readers: Reader[]) {
  const current = await inspect(ctx, old);
  if (current === undefined) {
    ctx.db.write((tx) => drop(tx, old));
    return;
  }
  const names = current.files.map((file) => file.name);
  const before = current.digest === old.treeHash ? manifestStamp(old.dir, names) : undefined;
  const safe = retire(ctx, old);
  let writtenAt: number | undefined;
  let clean: ArchiveFile[] | undefined;
  try {
    const candidate = await cleanCandidate(ctx, old, safe, names, before);
    if (candidate) {
      writtenAt = ctx.db.write((tx) => drop(tx, old));
      if (writtenAt === undefined) throw new KodaError('db.conflict');
      authenticate(ctx, 'checkout', old, safe);
      if (unchanged(safe, names, candidate.before, candidate.files)) clean = candidate.files;
    }
    if (!clean) {
      // An open writer can block a second move. Record the edit in the same physical folder.
      const latest = await inspect(ctx, old, safe);
      if (!latest) throw new KodaError('db.conflict');
      preserve(ctx, old, safe, latest.digest, readers);
      return;
    }
  } catch (error) {
    authenticate(ctx, 'checkout', old, safe);
    if (lstatSync(old.dir, { throwIfNoEntry: false })) throw new KodaError('db.conflict');
    renameSync(safe, old.dir);
    if (writtenAt !== undefined) reinstate(ctx, old, writtenAt);
    throw error;
  }
  discard(safe, clean);
}

async function install(
  ctx: Context,
  item: Checkout,
  demand: Demand,
  prior: Checkout | undefined,
  readers: Reader[],
) {
  const { row } = demand;
  const prepared = await stage(ctx, item.root, row);
  let installed = false;
  try {
    const live = read(ctx, row.id);
    if (
      live.version !== row.version ||
      live.trusted !== row.trusted ||
      live.agentId !== row.agentId
    )
      throw new KodaError('db.conflict');
    if (prior) await remove(ctx, prior, readers);
    const state = stamp(prepared.dir, row);
    await publish(ctx, prepared, item);
    installed = true;
    try {
      authenticate(ctx, 'checkout', item);
      const preparedState = verified(item, row, state);
      update(ctx, item);
      return preparedState;
    } catch (error) {
      const current = await inspect(ctx, item);
      if (current?.digest === item.treeHash) discard(item.dir, current.files);
      throw error;
    }
  } finally {
    if (!installed) await prepared.cleanup();
  }
}

function priorState(ctx: Context, item: Checkout, row: Row) {
  try {
    authenticate(ctx, 'checkout', item);
    return stamp(item.dir, row);
  } catch {
    // A missing or incomplete checkout still enters the usual repair and preservation path.
    return undefined;
  }
}
async function reconcile(
  ctx: Context,
  root: string,
  prior: Checkout | undefined,
  demand: Demand,
  readers: Reader[],
) {
  const { row } = demand;
  const dir = join(root, 'koda-' + row.name);
  const refs = demand.readers.length;
  const item: Checkout = {
    root,
    skillId: row.id,
    dir,
    version: row.version,
    treeHash: expected(row),
    refs,
    proof: null,
  };
  if (prior && prior.version === item.version && prior.treeHash === item.treeHash) {
    const state = priorState(ctx, prior, row);
    const current = await inspect(ctx, prior);
    if (current?.digest === prior.treeHash) {
      retake(ctx, prior, refs);
      return verified(prior, row, state);
    }
  }
  try {
    return await install(ctx, item, demand, prior, readers);
  } catch (error) {
    // Never leave stale files in the discovery tree after an untrusted or unreadable revision.
    if (
      prior &&
      checkouts(ctx, root).some((s) => s.skillId === row.id && s.version === prior.version)
    )
      await remove(ctx, prior, readers);
    throw error;
  }
}

async function parallel<T>(items: T[], body: (item: T) => Promise<void>) {
  const workers = Math.min(8, items.length);
  let index = 0;
  async function work() {
    while (index < items.length) {
      const item = items[index++];
      if (item) await body(item);
    }
  }
  await Promise.all(Array.from({ length: workers }, work));
}

function holders(ctx: Context, root: string, prior: Checkout[], requests: Map<string, Demand>) {
  // The first session to start may have acquired this name after another session claimed it.
  const owners = new Map<string, string>();
  for (const entry of prior) {
    const row = requests.get(entry.skillId)?.row;
    if (row && entry.dir === join(root, 'koda-' + row.name)) owners.set(row.name, row.id);
  }
  for (const [id, demand] of requests) {
    const name = demand.row.name;
    const held = owners.get(name);
    if (held && held !== id) {
      warn(ctx, demand.readers);
      requests.delete(id);
    } else owners.set(name, id);
  }
}

/** One mutex per physical family protects both sharing by ID and collisions by folder name. */
export async function syncRoot(
  ctx: Context,
  root: string,
  demands: Map<string, Demand>,
  readers: Reader[],
) {
  const ready = new Map<string, Verified>();
  const keep = new Map<string, Checkout>();
  const prior = checkouts(ctx, root);
  holders(ctx, root, prior, demands);
  await parallel(prior, async (old) => {
    const demand = demands.get(old.skillId);
    if (demand && old.dir === join(root, 'koda-' + demand.row.name)) {
      keep.set(old.skillId, old);
      return;
    }
    try {
      await remove(ctx, old, readers);
    } catch {
      warn(ctx, readers);
    }
  });
  await parallel([...demands.values()], async (demand) => {
    try {
      const state = await reconcile(ctx, root, keep.get(demand.row.id), demand, readers);
      if (state) ready.set(demand.row.id, state);
    } catch {
      warn(ctx, demand.readers);
    }
  });
  return ready;
}

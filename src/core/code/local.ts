import { isAbsolute, join, resolve } from 'node:path';
import { KodaError } from '../kernel';
import type { GitRead } from '../knowledge';
import { isWithin } from '../workspace';
import type { Lease } from './cache';
import type { Git } from './commands';
import { checked, contents, copyObjects, slices, type Store } from './objects';
import { invalid, validateRef } from './policy';
import { isOid, snapshot } from './tree';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const REF_BYTES = 4096;

function text(store: Store, path: string) {
  return contents(store, path, async (fd, size) => {
    if (size > REF_BYTES) throw invalid();
    const bytes = Buffer.alloc(size);
    const result = await fd.read(bytes, 0, size, 0);
    if (result.bytesRead !== size) throw invalid();
    return utf8.decode(bytes).replace(/\r?\n$/, '');
  });
}

async function metadata(root: Store) {
  if (!isAbsolute(root.path)) throw invalid();
  try {
    if (!(await checked(root, root.path))?.isDirectory()) throw invalid();
  } catch {
    throw new KodaError('knowledge.location_missing');
  }
  let path = join(root.path, '.git');
  const entry = await checked(root, path);
  if (!entry) return root;
  if (entry.isFile()) {
    const line = await text(root, path);
    if (!line?.startsWith('gitdir: ')) throw invalid();
    path = resolve(root.path, line.slice(8));
    if (!isWithin(path, root.path) || !(await checked(root, path))?.isDirectory()) throw invalid();
  } else if (!entry.isDirectory()) throw invalid();
  return { path, allowed: root.allowed };
}

async function packed(store: Store, refs: readonly string[], signal: AbortSignal) {
  const result = new Map<string, string>();
  await contents(store, join(store.path, 'packed-refs'), async (fd, size) => {
    let pending = '';
    for await (const bytes of slices(fd, size, signal)) {
      const lines = (pending + bytes.toString('latin1')).split('\n');
      pending = lines.pop()!;
      if (pending.length > REF_BYTES) throw invalid();
      for (const raw of lines) {
        const split = raw.indexOf(' ');
        if (split < 0 || raw[0] === '#') continue;
        const name = Buffer.from(raw.slice(split + 1).trimEnd(), 'latin1').toString();
        if (refs.includes(name)) result.set(name, raw.slice(0, split));
      }
    }
    if (pending) throw invalid();
  });
  return result;
}

function candidates(ref: string) {
  if (ref === 'HEAD' || ref.startsWith('refs/')) return [ref];
  return ['refs/' + ref, 'refs/tags/' + ref, 'refs/heads/' + ref, 'refs/remotes/' + ref];
}

async function resolveRef(store: Store, ref: string, signal: AbortSignal) {
  const head = await text(store, join(store.path, 'HEAD'));
  if (!head) throw invalid();
  if (isOid(ref)) return ref;
  let names = candidates(ref);
  for (let depth = 0; depth < 6; depth++) {
    const stored = await packed(store, names, signal);
    let value: string | undefined;
    for (const name of names) {
      const path = join(store.path, name);
      if ((await checked(store, path))?.isDirectory()) continue;
      value = (await text(store, path)) ?? stored.get(name);
      if (value) break;
    }
    if (!value) throw invalid();
    if (isOid(value)) return value;
    if (!value.startsWith('ref: refs/')) throw invalid();
    const next = value.slice(5);
    validateRef(next);
    names = [next];
  }
  throw invalid();
}

export async function resolveCommit(git: Git, name: string) {
  if (!isOid(name) && name !== 'HEAD' && name !== 'FETCH_HEAD') throw invalid();
  const result = await git.run(
    ['rev-parse', '--verify', '--end-of-options', name + '^{commit}'],
    100,
    { inRepo: true },
  );
  const commit = result.toString().trim();
  if (!isOid(commit)) throw invalid();
  return commit;
}

export async function local(git: Git, lease: Lease, input: GitRead, allowed: Store['allowed']) {
  if (!('path' in input.source)) throw invalid();
  const root = input.source.path;
  const store = await metadata({ path: root, allowed });
  const oid = await resolveRef(store, input.ref, git.signal);
  await git.init(oid.length === 40 ? 'sha1' : 'sha256', lease.measure);
  await copyObjects(git, lease, store);
  const revision = await resolveCommit(git, oid);
  return snapshot(git, revision, input.previous, {
    async allowed(name) {
      const path = join(root, name);
      try {
        await checked({ path: root, allowed }, path);
        return true;
      } catch {
        return false;
      }
    },
  });
}

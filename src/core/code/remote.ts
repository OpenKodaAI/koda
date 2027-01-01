import { rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { GitRead } from '../knowledge';
import type { Lease } from './cache';
import type { Git } from './commands';
import { resolveCommit } from './local';
import { checked, contents, copyObjects, type Store } from './objects';
import { authorized, httpsRepository, invalid } from './policy';
import type { KnowledgeGitDeps } from './ports';
import { directory } from './private-paths';
import { isOid, snapshot } from './tree';

const TRANSFER = [
  '--quiet',
  '--depth=1',
  '--filter=blob:limit=1m',
  '--no-recurse-submodules',
  '--no-tags',
];
const CLONE = ['clone', '--bare', '--template=', '--no-local'];
const FETCH = ['fetch', '--no-auto-maintenance'];

/** Resolve with the same private home as the transfer, with transports disabled. */
async function effective(git: Git, raw: string) {
  const url = httpsRepository(raw);
  const result = await git.run(
    ['ls-remote', '--get-url', '--end-of-options', url.href],
    Buffer.byteLength(url.href) + 2,
  );
  if (result.toString().replace(/\r?\n$/, '') !== url.href) throw invalid();
  return url;
}

async function transfer(
  git: Git,
  lease: Lease,
  authorize: KnowledgeGitDeps['authorize'],
  input: GitRead,
  clone: boolean,
) {
  if (!('url' in input.source)) throw invalid();
  const { accountId } = input.source;
  const url = await effective(git, input.source.url);
  const args = clone
    ? [...CLONE, ...TRANSFER, '--end-of-options', url.href, git.repo]
    : [...FETCH, ...TRANSFER, '--end-of-options', url.href, input.ref];
  const grant = await authorize({
    url: url.href,
    signal: git.signal,
    ...(accountId !== undefined ? { accountId } : {}),
  });
  try {
    const network = await authorized(url, accountId, grant);
    await git.run(args, 4096, { network, inRepo: !clone, measure: lease.measure });
  } finally {
    await grant.credential?.dispose();
  }
}

async function replace(git: Git, name: string, value: string) {
  await directory(git.repo);
  const tmp = join(git.home, name + '.tmp');
  await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
  await rename(tmp, join(git.repo, name));
}

async function neutralize(git: Git) {
  // A partial clone installs a promisor URL for lazy fetches. Discard the generated
  // transport configuration before reading trees or attaching the previous objects.
  const algorithm = (await git.run(['rev-parse', '--show-object-format'], 32, { inRepo: true }))
    .toString()
    .trim();
  if (algorithm !== 'sha1' && algorithm !== 'sha256') throw invalid();
  const extension = algorithm === 'sha256' ? '1\n[extensions]\nobjectFormat = sha256\n' : '0\n';
  await replace(git, 'config', '[core]\nbare = true\nrepositoryFormatVersion = ' + extension);
}

async function cached(cache: string, previous?: string) {
  if (!previous || !isOid(previous)) return;
  const store: Store = { path: cache, allowed: () => true };
  const head = await contents(store, join(cache, 'HEAD'), async (fd, size) => {
    if (size > 66) return;
    const bytes = Buffer.alloc(size);
    await fd.read(bytes, 0, size, 0);
    return bytes.toString().trim();
  });
  if (head === previous && (await checked(store, join(cache, 'objects')))?.isDirectory())
    return store;
}

async function retrieve(
  git: Git,
  lease: Lease,
  input: GitRead,
  authorize: KnowledgeGitDeps['authorize'],
  prior?: Store,
) {
  if (prior && input.previous) {
    await git.init(input.previous.length === 40 ? 'sha1' : 'sha256', lease.measure);
  } else {
    await transfer(git, lease, authorize, input, true);
    await neutralize(git);
    if (input.ref === 'HEAD') return resolveCommit(git, 'HEAD');
  }
  await transfer(git, lease, authorize, input, false);
  await neutralize(git);
  const head = await resolveCommit(git, 'FETCH_HEAD');
  await unlink(join(git.repo, 'FETCH_HEAD'));
  return head;
}

export async function remote(
  git: Git,
  lease: Lease,
  input: GitRead,
  authorize: KnowledgeGitDeps['authorize'],
) {
  const prior = await cached(lease.cache, input.previous);
  const head = await retrieve(git, lease, input, authorize, prior);
  await replace(git, 'HEAD', head + '\n');
  await lease.measure();
  // Historical objects exist only for the local comparison. A later network operation never
  // sees old packs or metadata and the persistent cache stays a shallow snapshot.
  const added: string[] = [];
  if (prior && input.previous !== head) await copyObjects(git, lease, prior, added);
  const result = await snapshot(git, head, prior ? input.previous : undefined, { filtered: true });
  for (const path of added) {
    await directory(dirname(path));
    await unlink(path);
  }
  return result;
}

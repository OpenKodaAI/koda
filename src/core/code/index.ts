/** Repository access for project operations and knowledge ingestion (L13 §5.2, L20 §5.1). */
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../kernel';
import type { GitRead, KnowledgeGit } from '../knowledge';
import { repositoryCache, type Lease } from './cache';
import { Git } from './commands';
import { local } from './local';
import { remote } from './remote';
import { httpsRepository, invalid, unavailable, validateRef } from './policy';
import type { KnowledgeGitDeps, RepositoryReader } from './ports';

export type * from './ports';
export { httpsRepository, validateRef };
export { createProjectGit, type ProjectGitDeps } from './git';
export { projectSearch } from './projects/search';
export {
  createProjects,
  type ProjectPlace,
  type ProjectsDeps,
  type TrustedCheckout,
} from './projects';
export { matchesGitCredential } from './git/credential';

function failure(input: GitRead, error: unknown) {
  input.signal.throwIfAborted();
  if (error instanceof KodaError) return error;
  return 'path' in input.source ? invalid() : unavailable();
}

type Files = Awaited<ReturnType<KnowledgeGit['read']>>['files'];

function managed(input: GitRead, lease: Lease, source: Files): Files {
  const { signal } = input;
  let cleanup: Promise<void> | undefined;
  function close() {
    signal.removeEventListener('abort', abort);
    return (cleanup ??= lease.close());
  }
  async function* consume() {
    try {
      yield* source;
      signal.throwIfAborted();
      if ('url' in input.source) await lease.publish();
    } catch (error) {
      throw failure(input, error);
    } finally {
      await close();
    }
  }
  const iterator = consume();
  async function stop() {
    // return() before the first next() skips the generator's finally block.
    try {
      return await iterator.return(undefined);
    } finally {
      await close();
    }
  }
  function abort() {
    void stop().catch(() => undefined);
  }
  signal.addEventListener('abort', abort, { once: true });
  return {
    [Symbol.asyncIterator]() {
      return { next: () => iterator.next(), return: stop };
    },
  };
}

export function createKnowledgeGit(d: KnowledgeGitDeps): RepositoryReader {
  const cache = repositoryCache(d);
  async function read(input: GitRead) {
    input.signal.throwIfAborted();
    validateRef(input.ref);
    const { source } = input;
    if ('url' in source) {
      httpsRepository(source.url);
      if (source.accountId !== undefined && !isId('acc', source.accountId))
        throw new KodaError('integrations.account_expired');
    }
    const lease = await cache.open(input);
    try {
      const git = new Git(d, lease.home, input.signal);
      await git.requireGit('url' in source);
      const result =
        'path' in source
          ? await local(git, lease, input, d.allowed)
          : await remote(git, lease, input, d.authorize);
      input.signal.throwIfAborted();
      return { ...result, files: managed(input, lease, result.files) };
    } catch (error) {
      await lease.close();
      throw error;
    }
  }
  return {
    pathsHeldOpen: cache.pathsHeldOpen,
    async read(input) {
      try {
        return await read(input);
      } catch (error) {
        throw failure(input, error);
      }
    },
    async remove(agentId, itemId) {
      try {
        await cache.remove(agentId, itemId);
      } catch (error) {
        if (error instanceof KodaError) throw error;
        throw new KodaError('storage.dir_unavailable');
      }
    },
  };
}

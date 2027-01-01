import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { realClock } from '../kernel';
import { createProcesses, type ProcessesDeps } from '../processes';
import { isListedEnvName } from '../secrets';
import { createLocalWorkspace } from '../workspace';
import { Git } from './commands';
import type { KnowledgeGitDeps } from './ports';

type Kernel = Pick<ProcessesDeps, 'ids' | 'logger' | 'db' | 'clock'> & { dir: string };

export async function gitFixture(kernel: Kernel, env: KnowledgeGitDeps['env']) {
  const root = await realpath(kernel.dir);
  const { spawner } = createProcesses({
    ...kernel,
    bootId: 'test',
    envPolicy: { isAllowedName: isListedEnvName },
  });
  const workspace = createLocalWorkspace({
    guard: () => 'outside_scope',
    clock: realClock,
    token: () => kernel.ids.ulid(),
    trashDir: join(root, 'trash'),
    sandbox: 'active',
    spawner: {
      async spawn({ stdin, ...request }) {
        // A mistaken transfer must fail in the fixture before any Git executable starts.
        if (request.env.GIT_ALLOW_PROTOCOL !== '') throw new Error('only offline processes here');
        const child = await spawner.spawn({
          ...request,
          stdin: stdin === 'null' ? 'ignore' : 'pipe',
        });
        if (!child.stdout) throw new Error('stdout required');
        return {
          ...child,
          pgid: child.pid,
          output: child.stdout,
          write(data) {
            child.stdin?.write(data);
          },
          endInput() {
            child.stdin?.end();
          },
        };
      },
    },
  });
  const controller = new AbortController();
  const usage = { held: 0, workspace: 0, cache: 0 };
  const d: KnowledgeGitDeps = {
    workspace,
    cacheRoot: join(root, 'cache'),
    env,
    clock: realClock,
    ids: kernel.ids,
    db: kernel.db,
    quota: {
      async ensureMeasured() {},
      reserve(_, n) {
        usage.held += n;
        return {
          release() {
            usage.held -= n;
          },
        };
      },
      reserveWorkspace(n) {
        usage.workspace += n;
        return {
          release() {
            usage.workspace -= n;
          },
        };
      },
      applyDelta(_tx, _id, delta) {
        usage.cache += delta.cache ?? 0;
      },
    },
    allowed: (path) => !path.endsWith('denied.md'),
    async authorize() {
      throw new Error('unexpected network grant');
    },
  };
  const home = join(root, 'fixture');
  await mkdir(join(home, 'hooks'), { recursive: true });
  await writeFile(join(home, 'empty'), '');
  const git = new Git(d, home, controller.signal);
  const input = {
    agentId: kernel.ids.next('agt'),
    itemId: kernel.ids.next('kno'),
    ref: 'HEAD',
    signal: controller.signal,
    source: { path: git.repo },
  };
  return { d, root, controller, git, usage, input };
}

async function plumbing(git: Git, args: string[], stdin?: Uint8Array) {
  return (await git.run(args, 512, { inRepo: true, ...(stdin ? { stdin } : {}) }))
    .toString()
    .trim();
}

export async function putBlob(git: Git, bytes: Uint8Array | string) {
  return plumbing(git, ['hash-object', '-w', '--stdin'], Buffer.from(bytes));
}

export async function commit(git: Git, entries: readonly string[], parent?: string) {
  const tree = await plumbing(
    git,
    ['mktree', '-z', '--missing'],
    Buffer.from(entries.join('\0') + '\0'),
  );
  const sha = await plumbing(git, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=local@fixture.invalid',
    'commit-tree',
    tree,
    '-m',
    'fixture',
    ...(parent ? ['-p', parent] : []),
  ]);
  await plumbing(git, ['update-ref', 'HEAD', sha]);
  return sha;
}

export async function collect<T>(source: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const entry of source) result.push(entry);
  return result;
}

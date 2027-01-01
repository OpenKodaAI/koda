import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Workspace } from '../../workspace';
import type { ProjectGitDeps } from './index';
import type { GitAuthorization, ObjectFormat } from '../ports';

export const url = 'https://forge.invalid:8443/org/repo.git';
export const accountId = 'acc_01ARZ3NDEKTSV4RRFFQ69G5FAV';
export const fetch = ['fetch', '--end-of-options', 'origin'] as const;
export const push = ['push', '--end-of-options', 'origin', 'HEAD:refs/heads/main'] as const;
export const transfer = { direction: 'push', remote: 'origin', accountId } as const;
export function reply(exitCode = 0, body = '') {
  return {
    pid: 1,
    pgid: 1,
    output: (async function* () {
      yield Buffer.from(body);
    })(),
    exited: Promise.resolve({ exitCode, signal: null }),
    kill() {},
    write() {},
    endInput() {},
  };
}
interface Checkout {
  root: string;
  config: string;
  deps: ProjectGitDeps;
}

export function transfers<T extends Checkout>(create: (format: ObjectFormat) => Promise<T>) {
  return async function network(format: ObjectFormat, remote = url) {
    const t = await create(format);
    await appendFile(t.config, '\n[remote "origin"]\nurl = ' + remote + '\n');
    const operations: Parameters<Workspace['exec']>[] = [];
    const orig = t.deps.workspace.exec;
    const helperPath = join(t.root, 'synthetic-helper');
    await writeFile(helperPath, '');
    const state = {
      nativeHelp: false,
      disposed: 0,
      port: 8443,
      fail: false,
      missing: false,
      authorized: 0,
    };
    t.deps.workspace.exec = async (...args) => {
      const [, argv, opts] = args;
      if (!state.nativeHelp && argv.includes('help')) return reply(0, 'http.curloptResolve\n');
      if (!opts.env.GIT_ALLOW_PROTOCOL && !argv.includes('lfs')) return orig(...args);
      operations.push(args);
      return reply(argv.includes('lfs') && state.missing ? 1 : state.fail ? 128 : 0);
    };
    t.deps.authorize = async (input) => {
      state.authorized++;
      const grant: GitAuthorization = {
        host: 'forge.invalid',
        port: state.port,
        address: '8.8.8.8',
      };
      if (input.accountId)
        grant.credential = {
          accountId,
          helperPath,
          dispose() {
            state.disposed++;
          },
        };
      return grant;
    };
    return { ...t, operations, state, helperPath };
  };
}

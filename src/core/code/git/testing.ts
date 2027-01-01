import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import type { Workspace } from '../../workspace';
import type { GitInvocation, ObjectFormat } from '../ports';
import { gitFixture } from '../testing';
import { createProjectGit, type ProjectGitDeps } from './index';

export async function setup(
  format: ObjectFormat,
  kernel: Parameters<typeof gitFixture>[0] & { close(): void },
) {
  onTestFinished(() => kernel.close());
  const { git, d, root, input } = await gitFixture(kernel, process.env);
  const cwd = git.repo;
  const signal = input.signal;
  await git.run(
    ['init', '--template=', '--initial-branch=main', '--object-format=' + format, '--', cwd],
    1024,
  );
  const config = join(cwd, '.git/config');
  await appendFile(config, '\n[user]\nname = Test\nemail = t@local.invalid\n');
  const calls: Parameters<Workspace['exec']>[] = [];
  const deps: ProjectGitDeps = {
    workspace: {
      ...d.workspace,
      exec: async (...args) => {
        calls.push(args);
        return d.workspace.exec(...args);
      },
    },
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      PATHEXT: process.env.PATHEXT,
      GIT_CONFIG_SYSTEM: process.env['GIT_CONFIG_SYSTEM'],
      HOME: root,
      USERPROFILE: root,
      XDG_CONFIG_HOME: root,
      SSH_AUTH_SOCK: join(root, 'agent.sock'),
    },
    authorize: d.authorize,
  };
  const client = createProjectGit(deps);
  const run = (
    argv: GitInvocation['argv'],
    extra: Partial<GitInvocation & { runHooks: boolean }> = {},
  ) => client.run({ argv, cwd, signal, ...extra });
  const inspect = () => client.inspect(cwd, signal);
  async function commit(name: string, content: string) {
    await writeFile(join(cwd, name), content);
    await run(['add', '--', name]);
    await run(['commit', '-m', 'fixture']);
  }
  return { cwd, config, root, calls, deps, client, run, inspect, commit, signal, kernel, git };
}

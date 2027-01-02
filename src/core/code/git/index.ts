import { KodaError } from '../../kernel';
import type { GitInvocation, ProjectGit } from '../ports';
import { checkInvocation, command, destination, oid, validate } from './arguments';
import { checkTarget, executor, workspacePaths, type ProjectGitDeps } from './process';
import { storedContent } from './lfs';
import { carried, machineSettings } from './machine';
import { mergeDriver, policy } from './registry';
import { configuration, review } from './review';
import { endpoint, transfer } from './transfer';

export { assertBinding, literalPathspecs, workspacePaths, type ProjectGitDeps } from './process';

export function createProjectGit(d: ProjectGitDeps): ProjectGit {
  let machine: ReadonlyMap<string, string> | undefined;
  async function prepare(i: GitInvocation) {
    checkTarget(d, i);
    const exec = executor(d, i);
    if (!machine) {
      const { stdout } = await exec(['version']);
      const match = /^git version (\d+)\.(\d+)(?:\.|\s|$)/.exec(stdout.toString());
      if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 39))
        throw new KodaError('git.version_too_old');
      machine = await machineSettings(exec);
    }
    return { exec, machine };
  }
  return {
    oid,
    validate,
    async endpoint({ cwd, signal, transfer, trustedHash }) {
      validate(transfer.remote, 'remote');
      const { exec } = await prepare({ cwd, signal, argv: ['version'] });
      const settings = await configuration(exec);
      if ((await review(d, cwd, settings)).gitConfigHash !== trustedHash)
        throw new KodaError('code.git_config_changed');
      return endpoint(exec, transfer, settings);
    },
    async inspect(cwd, signal) {
      const { exec } = await prepare({ cwd, signal, argv: ['version'] });
      const settings = await configuration(exec);
      const { gitConfigHash, entries, observations, hooksPath } = await review(d, cwd, settings);
      const hosts = new Set<string>();
      for (const setting of settings) {
        if (!setting.local || !/^remote\..+\.(?:push)?url$/i.test(setting.key)) continue;
        try {
          hosts.add(destination(setting.value).hostname.toLowerCase().replace(/\.$/, ''));
        } catch {
          // A local-only remote may be reviewed. It grants no network destination.
        }
      }
      const programs = {
        commitHooks: !!hooksPath,
        mergeDriver: settings.some((s) => s.local && mergeDriver.test(s.key)),
      };
      return {
        gitConfigHash,
        entries,
        programs,
        remoteHosts: [...hosts].sort(),
        ...(observations ? { observations } : {}),
      };
    },
    async run(i) {
      checkInvocation(i, workspacePaths(d.workspace));
      const { exec, machine } = await prepare(i);
      const settings = await configuration(exec);
      const cmd = i.argv[0];
      if (settings.some((s) => s.local && /^core\.(worktree|unsetenvvars)$/i.test(s.key)))
        throw new KodaError('code.path_denied');
      let hooksPath;
      if (i.agent && !i.trustedHash) throw new KodaError('code.untrusted');
      if (i.trustedHash && (i.agent || i.transfer || cmd === 'commit' || cmd === 'stash')) {
        const snapshot = await review(d, i.cwd, settings);
        if (i.trustedHash !== snapshot.gitConfigHash)
          throw new KodaError('code.git_config_changed');
        hooksPath = snapshot.hooksPath;
      }
      const { args: own, sandboxed } = policy(settings, i, hooksPath);
      const args = [...carried(machine, settings), ...own];
      if (cmd === 'init' && !settings.some(({ key }) => key === 'init.defaultbranch'))
        args.push('init.defaultBranch=main');
      if (i.agent && i.agent.execute !== sandboxed) throw new KodaError('guardrail.denied');
      if (i.transfer) return transfer(d, i, i.transfer, exec, settings, args, sandboxed);
      const content = storedContent(settings, i.argv);
      return exec(command(i.argv), {
        primary: true,
        overrides: content ? [...args, ...content] : args,
        sandboxed,
        lfsContent: !!content,
      });
    },
  };
}
export { matchesGitCredential } from './credential';

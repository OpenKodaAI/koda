import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureGit } from '../../../../test/fixtures/git';
import type { desktopFixture, DesktopOptions } from './m4-fixture';
import { programOf, withHostAgent } from './m10-host-agent-fixture';

/** A Git repository on an SSH host in the composed Core. The host runs the real Git. */

let keys = 0;
/** Each command of a person has one of its own. */
export const key = () => `01ARZ3NDEKTSV4RRFFQ6${String((keys += 1)).padStart(6, '0')}`;

/** The Git of this computer, for a program of the same name in front of it. */
export const realGit = (process.env['PATH'] ?? '/usr/bin')
  .split(':')
  .map((folder) => join(folder, 'git'))
  .find((path) => existsSync(path));

const ADA = ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.invalid'];

export const withHostProject =
  (start: Parameters<typeof desktopFixture>[0], there?: Parameters<typeof withHostAgent>[1]) =>
  (options: Parameters<ReturnType<typeof withHostAgent>>[0] & DesktopOptions = {}) =>
    hostProject(withHostAgent(start, there), options);

async function hostProject(
  rig: ReturnType<typeof withHostAgent>,
  options: Parameters<ReturnType<typeof withHostAgent>>[0] & DesktopOptions,
) {
  const t = await rig(options);
  const { id, fake } = t;
  const home = fake.here ?? t.home;
  writeFileSync(
    join(home, '.gitconfig'),
    '[user]\n  name = Ada\n  email = ada@example.invalid\n[init]\n  defaultBranch = main\n',
  );
  const root = join(home, 'work', 'app');
  mkdirSync(root, { recursive: true });
  const inRoot = await fixtureGit(root);
  /** Git as the user of the host has it. The first argument is the folder. */
  const git = async (at: string, ...args: string[]) =>
    (await inRoot('-C', at, ...ADA, ...args)).trim();
  await git(root, 'init', '--quiet', '-b', 'main');
  writeFileSync(join(root, 'one.txt'), 'one\ntwo\n');
  await git(root, 'add', '-A');
  await git(root, 'commit', '--quiet', '-m', 'first');
  const { code } = t.t.client;
  const add = async (path = root) => (await code.addProject({ hostId: id, path })).value;
  async function trust(repoId: `rep_${string}`) {
    const { preview } = await code.getRepo({ repoId, preview: true });
    if (!preview) throw new Error('no preview');
    return (await code.trustProject({ repoId, reviewHash: preview.reviewHash })).value;
  }
  return {
    ...t,
    code,
    git,
    root,
    add,
    trust,
    /** A project that a person trusts, and its main checkout. */
    async ready(path = root) {
      const repo = await trust((await add(path)).id);
      const primary = repo.worktrees.find((tree) => tree.primary);
      if (!primary) throw new Error('no main checkout');
      return { repo, repoId: repo.id, worktreeId: primary.id };
    },
    /** Every Git that starts there leaves a line, whatever started it. */
    watched() {
      const log = join(home, 'git.log');
      programOf(home, 'git', `printf '%s\\n' "$*" >> '${log}'\nexec '${realGit}' "$@"`);
      return {
        clear: () => writeFileSync(log, ''),
        lines: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
      };
    },
    /** How often the Core asked the host for a new process. */
    commands: () =>
      'log' in fake ? (fake as { log: { commands: unknown[] } }).log.commands.length : 0,
  };
}
export type HostProject = Awaited<ReturnType<typeof hostProject>>;

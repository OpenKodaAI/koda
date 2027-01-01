import { KodaError } from '../../kernel';
import type { GitToolAction } from '../ports';
import type { AgentCheckout, Operation } from './agent-scope';
import { slug } from './discovery';
import { identity } from './profiles';
import { checked, hash } from './shared';
import { resolveRef } from './start';
import { changed, filesState, indexState, names } from './agent-state';

export async function branchOf({ run, d }: Pick<AgentCheckout, 'd' | 'run'>) {
  const result = await run(['symbolic-ref', '--quiet', 'HEAD'], { acceptExit: [0, 1] });
  if (result.exitCode === 1) return 'HEAD';
  if (!result.text.startsWith('refs/heads/')) throw new KodaError('git.invalid_ref');
  const branch = result.text.slice('refs/heads/'.length);
  d.git.validate(branch, 'branch');
  return branch;
}

async function diffPlan(
  a: AgentCheckout,
  action: Extract<GitToolAction, { kind: 'diff' }>,
): Promise<Operation> {
  const args = [
    ...(action.staged ? ['--cached'] : []),
    '--no-renames',
    '--',
    ...(action.path ? [action.path] : []),
  ];
  // A directory pathspec can cover more than one file. Bind every affected path.
  const files = names((await a.run(['diff', '--name-only', '-z', ...args])).data);
  if (action.path && !files.length) files.push(action.path);
  return {
    target: action.staged ? 'git diff --cached' : 'git diff',
    argv: ['diff', '--no-color', ...args],
    paths: files,
  };
}

async function showPlan(a: AgentCheckout, rev: string): Promise<Operation> {
  const sha = await resolveRef(a.d, a.w, rev, a.signal);
  const { data } = await a.run([
    'diff-tree',
    '--root',
    '--no-commit-id',
    '-r',
    '-m',
    '--no-renames',
    '--name-only',
    '-z',
    '--end-of-options',
    sha,
    '--',
  ]);
  return {
    target: 'git show ' + sha,
    argv: [
      'show',
      '--format=medium',
      '--no-color',
      '--no-notes',
      '--no-renames',
      '--end-of-options',
      sha,
      '--',
    ],
    paths: names(data),
  };
}

async function author(a: AgentCheckout) {
  const profile = identity(a.d, a.r.git_profile_id, a.r.forge);
  if (profile) return { profile };
  const config = [];
  for (const key of ['user.name', 'user.email']) {
    const value = (await a.run(['config', '--get', key], { acceptExit: [0, 1] })).text;
    if (!value) throw new KodaError('git.identity_missing');
    config.push(value);
  }
  return { configured: hash(config) };
}
function messageFor(a: AgentCheckout, message: string) {
  if (!a.d.settings.get('git.coAuthor')) return message;
  const name = a.name.replace(/[<>\p{Cc}]+/gu, ' ').trim() || 'Agent';
  return (
    message.trimEnd() +
    '\n\nCo-authored-by: ' +
    name +
    ' (Koda) <' +
    (slug(name) || a.scope.agentId) +
    '@agents.koda.invalid>\n'
  );
}

async function commitSelection(
  a: AgentCheckout,
  action: Extract<GitToolAction, { kind: 'commit' }>,
) {
  const stage = action.paths ? [...new Set(action.paths)] : undefined;
  const selected =
    stage ??
    (action.all
      ? await changed(a, false)
      : names((await a.run(['diff', '--cached', '--no-renames', '--name-only', '-z', '--'])).data));
  if (!selected.length) throw new KodaError('git.nothing_staged');
  const work = stage || action.all ? await filesState(a, selected) : undefined;
  const mode = stage ? '--only' : action.all ? '--all' : '';
  return { stage, selected, work, mode };
}
async function commitPlan(
  a: AgentCheckout,
  action: Extract<GitToolAction, { kind: 'commit' }>,
): Promise<Operation> {
  if (!a.programs) throw new KodaError('code.untrusted');
  const { profile, configured } = await author(a);
  const { stage, selected, work, mode } = await commitSelection(a, action);
  const branch = await branchOf(a);
  const hooks = action.runHooks && a.programs.commitHooks;
  return {
    argv: ['commit', ...(mode ? [mode] : []), '-F', '-', ...(stage ? ['--', ...stage] : [])],
    target: 'git commit ' + branch + (action.runHooks ? '' : ' (skip hooks)'),
    branch,
    paths: selected,
    ...(stage && work ? { stage: { paths: stage, work } } : {}),
    options: {
      runHooks: action.runHooks,
      stdin: Buffer.from(messageFor(a, action.message)),
      ...(profile ? { identity: profile } : {}),
    },
    runsCode: hooks,
    evidence: [configured, await indexState(a), work],
  };
}
async function stashPlan(a: AgentCheckout, action: 'apply' | 'push' | 'pop'): Promise<Operation> {
  if (!a.programs) throw new KodaError('code.untrusted');
  const save = action === 'push';
  const files = await changed(a, true);
  const state = [await indexState(a), await filesState(a, files)];
  if (!save) {
    const stash = await a.run(
      ['rev-parse', '--verify', '--quiet', '--end-of-options', 'stash@{0}'],
      { acceptExit: [0, 1, 128] },
    );
    if (stash.exitCode) throw new KodaError('git.stash_not_found');
    const sha = a.d.git.oid(stash.text, a.w.format);
    state.push(sha);
    const diff = await a.run([
      'stash',
      'show',
      '--no-ext-diff',
      '--no-textconv',
      '--include-untracked',
      '--no-renames',
      '--name-only',
      '-z',
      'stash@{0}',
    ]);
    files.push(...names(diff.data));
  }
  const profile = identity(a.d, a.r.git_profile_id, a.r.forge);
  return {
    argv: ['stash', action, ...(save ? ['--include-untracked'] : ['--index', 'stash@{0}'])],
    target: 'git stash ' + action,
    paths: [...new Set(files)],
    evidence: state,
    runsCode: !save && a.programs.mergeDriver,
    ...(profile ? { options: { identity: profile } } : {}),
  };
}

async function switchPlan(a: AgentCheckout, name: string): Promise<Operation> {
  const sha = await resolveRef(a.d, a.w, 'refs/heads/' + name, a.signal);
  const changed = await a.run([
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--end-of-options',
    'HEAD',
    sha,
    '--',
  ]);
  return {
    target: 'git switch ' + name,
    argv: ['switch', '--no-guess', '--end-of-options', name],
    branch: name,
    evidence: [sha, await indexState(a)],
    paths: names(changed.data),
  };
}

export async function localPlan(
  a: AgentCheckout,
  action: Exclude<GitToolAction, { kind: 'push' | 'pull' | 'fetch' }>,
): Promise<Operation> {
  switch (action.kind) {
    case 'status':
      return {
        target: 'git status',
        argv: ['status', '--porcelain=v1', '--branch', '--untracked-files=all'],
      };
    case 'diff':
      return diffPlan(a, action);
    case 'show':
      return showPlan(a, action.rev);
    case 'log': {
      const paths = action.path ? [action.path] : [];
      return {
        target: 'git log',
        argv: [
          'log',
          '--no-color',
          '--no-notes',
          '-n',
          String(action.limit),
          '--format=%H %aI %an %s',
          '--',
          ...paths,
        ],
        paths,
      };
    }
    case 'branch': {
      const sha = await resolveRef(a.d, a.w, action.from ?? 'HEAD', a.signal);
      return {
        target: 'git branch ' + action.name + ' ' + sha,
        argv: ['branch', '--no-track', '--end-of-options', action.name, sha],
        branch: action.name,
        head: sha,
      };
    }
    case 'switch':
      return switchPlan(a, action.name);
    case 'commit':
      return commitPlan(a, action);
    case 'stash':
      return stashPlan(a, action.action);
  }
}
export function absolute(a: AgentCheckout, op: Operation) {
  return (op.paths ?? []).map((path) => checked(a.d, a.w.root, path));
}

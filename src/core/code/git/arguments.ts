import { win32 } from 'node:path';
import { GitOidSchema } from '@koda/contracts/entities/code';
import { KodaError } from '../../kernel';
import { httpsRepository, validateRef } from '../policy';
import type { GitInvocation, ObjectFormat, ProjectGit } from '../ports';

export const refused = () => new KodaError('git.url_refused');
const invalid = () => new KodaError('git.invalid_ref');
export function oid(value: string, format: ObjectFormat) {
  if (!GitOidSchema.safeParse(value).success || value.length !== (format === 'sha1' ? 40 : 64))
    throw invalid();
  return value;
}
export function destination(value: string) {
  try {
    if (value.includes('::') || /[\p{Cc}\s\\?#]/u.test(value)) throw refused();
    if (value.startsWith('https://')) return httpsRepository(value);
    const scp = /^([a-zA-Z0-9_][\w.-]*)@([a-zA-Z0-9._-]+):(.+)$/.exec(value);
    const ssh = scp ? 'ssh://' + scp[1] + '@' + scp[2] + '/' + scp[3] : value;
    if (!/^ssh:\/\/(?:[\w][\w.-]*@)?[a-zA-Z0-9.-]+(?::\d+)?\//.test(ssh)) throw refused();
    const url = new URL(ssh);
    httpsRepository('https://' + ssh.slice(6).replace(/^[^/]+@/, ''));
    return url;
  } catch {
    throw refused();
  }
}
export const validate: ProjectGit['validate'] = (value, kind) => {
  if (kind === 'url') {
    destination(value);
    return;
  }
  if (!value || value.startsWith('-') || /[\p{Cc}]/u.test(value)) throw invalid();
  if (kind === 'path') {
    if (
      win32.isAbsolute(value) ||
      /^[a-z]:/i.test(value) ||
      value.split(/[\\/]/).some((p) => p === '..' || p.toLowerCase() === '.git')
    )
      throw invalid();
    return;
  }
  validateRef(value);
  if (kind === 'branch' && value === 'HEAD') throw invalid();
  if (kind === 'remote' && !/^[\w][\w./-]*$/.test(value)) throw invalid();
};
const commands = new Set(
  'version config remote rev-parse symbolic-ref show-ref for-each-ref worktree branch status diff diff-tree rev-list log show blame stash add restore reset commit ls-files write-tree commit-tree update-ref read-tree ls-tree hash-object merge-base switch cat-file check-ref-format check-ignore check-attr init clone push pull fetch ls-remote'.split(
    ' ',
  ),
);
const transport = new Set(['clone', 'push', 'pull', 'fetch', 'ls-remote']);
const disallowed =
  /^(?:--(?:out(?:put)?(?:=|$)|ext-diff|textconv|exec|upload|receive|trailer|recurse-submodules|config|filter=|bundle-uri|reflog-action|pathspec-from-file=(?!-$)|git-dir|work-tree|no-index|submodule=|show-signature|signoff-program|gpg-sign|edit$|interactive|patch$|paginate|rebase|strategy|reference|separate-git-dir)|-c(?:$|[^a-z])|-S|-u[^\d])/;
const allowedNetwork =
  /^(?:--(?:no-recurse-submodules|template=|quiet|porcelain|prune|ff-only|no-tags|tags|no-write-fetch-head|no-auto-maintenance|set-upstream|no-progress|heads|refs|exit-code|single-branch|depth=[1-9]\d*|force-with-lease=refs\/heads\/[^:]+:(?:[a-f0-9]{40}|[a-f0-9]{64}))|-u)$/;
function direction(i: GitInvocation) {
  const cmd = i.argv[0];
  if (cmd === 'pull') return 'fetch';
  if (cmd === 'ls-remote') return i.transfer?.direction === 'push' ? 'push' : 'fetch';
  return cmd;
}
function validateTransfer(i: GitInvocation) {
  const [cmd, ...args] = i.argv;
  const split = args.indexOf('--end-of-options');
  const t = i.transfer;
  if (!t || split < 0 || args[split + 1] !== t.remote || t.direction !== direction(i))
    throw refused();
  if (args.slice(0, split).some((opt) => !allowedNetwork.test(opt))) throw refused();
  for (const opt of args.slice(0, split)) {
    if (opt.startsWith('--force-with-lease=')) {
      if (cmd !== 'push') throw refused();
      validate(opt.slice('--force-with-lease=refs/heads/'.length, opt.lastIndexOf(':')), 'branch');
    }
  }
  if (cmd === 'clone' || t.remote.includes(':')) validate(t.remote, 'url');
  else validate(t.remote, 'remote');
  const rest = args.slice(split + 2);
  if (cmd === 'clone') {
    if (rest.length !== 1 || !rest[0] || rest[0].startsWith('-') || /[\p{Cc}]/u.test(rest[0]))
      throw invalid();
    return;
  }
  if (cmd === 'push' && rest.length !== 1) throw invalid();
  for (const ref of rest) {
    const parts = ref.split(':');
    if (parts.length > 2 || ref.startsWith('+')) throw invalid();
    for (const part of parts) validate(part, 'ref');
  }
}
export function checkInvocation(
  i: GitInvocation & { runHooks?: boolean },
  { isAbsolute }: Pick<typeof win32, 'isAbsolute'>,
) {
  const [cmd, ...args] = i.argv;
  if (!commands.has(cmd) || i.argv.some((a) => a.includes('\0'))) throw invalid();
  if (i.indexFile !== undefined && !isAbsolute(i.indexFile)) throw invalid();
  if (i.runHooks && (!i.trustedHash || cmd !== 'commit')) throw new KodaError('code.untrusted');
  if (transport.has(cmd)) return validateTransfer(i);
  if (i.transfer) throw refused();
  if (cmd === 'config' && !/^--get user\.(name|email)$/.test(args.join(' '))) throw invalid();
  // Nobody's templates: a hook in them would be one that no person read.
  if (cmd === 'init' && args.join(' ') !== '--quiet --template=') throw invalid();
  if (cmd === 'remote' && args[0] !== 'get-url') throw invalid();
  if (cmd === 'worktree' && !['add', 'remove', 'list', 'prune'].includes(args[0] ?? ''))
    throw invalid();
  let paths = false;
  const end = args.indexOf('--end-of-options');
  if (cmd === 'worktree' && args[0] === 'add' && args.includes('-b'))
    validate(args[args.indexOf('-b') + 1] ?? '', 'branch');
  if (cmd === 'remote') validate(args.at(-1) ?? '', 'remote');
  for (const [index, arg] of args.entries()) {
    if (
      index > 0 &&
      args[index - 1] === '-m' &&
      ['commit', 'commit-tree', 'stash', 'update-ref'].includes(cmd)
    )
      continue;
    if (paths) {
      validate(arg, 'path');
      continue;
    }
    if (arg === '--') {
      paths = true;
      continue;
    }
    if (end !== -1 && index > end) {
      if (arg.startsWith('-')) throw invalid();
      if (cmd === 'switch' || cmd === 'branch') validate(arg, 'ref');
    }
    if (disallowed.test(arg) || /[\p{Cc}]/u.test(arg)) throw invalid();
  }
}
export function command([cmd, ...args]: readonly [string, ...string[]]) {
  const extra: string[] = [];
  if (['diff', 'diff-tree', 'log', 'show', 'blame'].includes(cmd))
    extra.push('--no-ext-diff', '--no-textconv');
  if (['diff', 'status'].includes(cmd)) extra.push('--ignore-submodules=all');
  if (['clone', 'push', 'pull', 'fetch'].includes(cmd)) extra.push('--no-recurse-submodules');
  if (cmd === 'clone') extra.push('--template=');
  return [cmd, ...extra.filter((flag) => !args.includes(flag)), ...args];
}

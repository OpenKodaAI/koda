import { KodaError } from '../../kernel';
import type { GitInvocation } from '../ports';
import { fixed } from './fixed';

const fixedNames = new Set(
  [...fixed.map((v) => v.split('=')[0]!), 'core.fsmonitor', 'core.hooksPath'].map((v) =>
    v.toLowerCase(),
  ),
);
const unreachable =
  /^(?:(?:alias|browser|difftool|guitool|imap|instaweb|man|mergetool|sendemail)\.|(?:diff|merge)\.(?:gui)?tool$|gc\.recentobjectshook$|help\.(browser|format)$|interactive\.difffilter$|receive\.procreceiverefs$|tar\..+\.command$|trailer\..+\.(cmd|command)$|uploadpack\.packobjectshook$|web\.browser$)/i;
const families = [
  /^(credential|http|url|submodule|promisor|remotes|lfs|git-lfs)\./i,
  /^branch\..+\.(merge|mergeoptions|pushremote|rebase|remote)$/i,
  /^remote\.(pushdefault|.+\.(advertisedas|fetch|mirror|partialclonefilter|promisor|proxy|proxyauthmethod|push|pushurl|receivepack|serveroption|uploadpack|url|vcs|lfsurl|lfspushurl))$/i,
  /^filter\..+\.(clean|process|required|smudge)$/i,
  /^hook\.(jobs|.+\.(command|enabled|event|jobs|parallel))$/i,
  /^(diff\..+\.(command|textconv)|merge\.(default|.+\.(driver|recursive)))$/i,
  /^(core\.(attributesfile|gitproxy|unsetenvvars|worktree)|extensions\.(partialclone|worktreeconfig))$/i,
  /^(bundle\..+\.uri|checkout\.defaultremote|fetch\.bundleuri|include\.path|includeif\..+\.path|protocol\..+\.allow|pull\.(octopus|rebase|twohead)|ssh\.variant|transfer\.bundleuri|user\.signingkey)$/i,
];
export function classification(key: string) {
  if (unreachable.test(key)) return 'not reachable';
  if (/^(?:credential|http)\./i.test(key) && key.toLowerCase() !== 'credential.helper')
    return 'enumerated';
  if (fixedNames.has(key.toLowerCase()) || /^(gpg\..+\.program|pager\..+)$/i.test(key))
    return 'fixed';
  if (families.some((rule) => rule.test(key))) return 'enumerated';
  return undefined;
}

export interface Setting {
  key: string;
  value: string;
  local: boolean;
  origin: string;
}
export const commitHook = /^(pre-commit|prepare-commit-msg|commit-msg|post-commit)$/;
export const mergeDriver = /^merge\..+\.driver$/i;
export const networkKey =
  /^(?:core\.gitproxy$|remote\..+\.(?:proxy|proxyauthmethod|vcs|uploadpack|receivepack)$|(?:url|http|credential)\.)/i;

function safeKey(key: string) {
  if (/[=\p{Cc}]/u.test(key) || key.length > 4096) throw new KodaError('code.path_denied');
  return key;
}
function overrides({ key, value, local }: Setting, hooks: boolean, merge: boolean): string[] {
  if (!classification(key)) return [];
  if (/^hook\..+\.(command|enabled|event)$/i.test(key)) {
    const name = safeKey(key.slice(0, key.lastIndexOf('.')));
    if (!hooks || !local)
      return [
        name + '.enabled=false',
        ...(/\.event$/i.test(key) && /^[a-z-]+$/.test(value)
          ? ['hook.' + value + '.enabled=false']
          : []),
      ];
  }
  if (!local) return [];
  if (/^pull\.(twohead|octopus)$/i.test(key))
    return [key + '=' + (key.endsWith('twohead') ? 'ort' : 'octopus')];
  if (/^pull\.rebase$/i.test(key) || /^branch\..+\.rebase$/i.test(key))
    return [safeKey(key) + '=false'];
  if (/^filter\..+\./i.test(key)) {
    const prefix = safeKey(key.slice(0, key.lastIndexOf('.')));
    return ['clean=', 'smudge=', 'process=', 'required=false'].map((v) => prefix + '.' + v);
  }
  if (/^diff\..+\.(command|textconv)$/i.test(key)) return [safeKey(key) + '='];
  if (mergeDriver.test(key) && !merge)
    return [safeKey(key) + '=git merge-file --marker-size=%L %A %O %B'];
  if (/^branch\..+\.mergeoptions$/i.test(key)) return [safeKey(key) + '='];
  if (/^credential\..+\.helper$/i.test(key)) return [safeKey(key) + '='];
  return [];
}
function signingPrograms(settings: Setting[]) {
  const programs = new Map<string, string>();
  for (const { key, value, local } of settings) {
    if (local || !/^gpg\.(?:(?:openpgp|ssh|x509)\.)?program$/i.test(key)) continue;
    if (!value || /[\p{Cc}]/u.test(value)) throw new KodaError('git.signing_failed');
    programs.set(key.toLowerCase(), value);
  }
  const pgp = programs.get('gpg.openpgp.program') ?? programs.get('gpg.program');
  if (pgp) {
    programs.set('gpg.program', pgp);
    programs.set('gpg.openpgp.program', pgp);
  }
  return [...programs].map(([key, value]) => key + '=' + value);
}
export function policy(
  settings: Setting[],
  i: GitInvocation & { runHooks?: boolean },
  hooksPath: string | undefined,
) {
  const [cmd, action] = i.argv;
  const commit = cmd === 'commit';
  const hooks = !!i.trustedHash && commit && i.runHooks === true && !!hooksPath;
  const merge =
    !!i.trustedHash &&
    (cmd === 'pull' || (cmd === 'stash' && (action === 'apply' || action === 'pop'))) &&
    settings.some((s) => s.local && mergeDriver.test(s.key));
  const args = [...new Set(settings.flatMap((s) => overrides(s, hooks, merge)))];
  if (hooks) args.push('core.hooksPath=' + hooksPath);
  const signing = i.identity?.signing;
  if (commit && signing && signing.kind !== 'none') {
    if (!signing.key || signing.key.startsWith('-')) throw new KodaError('git.signing_failed');
    args.push(
      ...signingPrograms(settings),
      'gpg.format=' + (signing.kind === 'ssh' ? 'ssh' : 'openpgp'),
      'user.signingKey=' + signing.key,
      'commit.gpgSign=true',
    );
  }
  return { args, sandboxed: hooks || merge };
}

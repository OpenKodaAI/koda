import { lineWords, programBase } from './command';
import { deletesOutside } from './deletes';
import { gitSubcommand } from './git';
import { hasGitComponent, type PathJudge } from './judge';
import { parseCommandLine } from './parse';
import { POSIX_SHELLS } from './names';
import { opaqueDanger } from './opaque';
import { mentionsPublish, publishes } from './publish';
import { releases } from './releases';
import { SIGNAL_PROGRAMS, signalsEverything } from './signals';
import { runsItsInput } from './stdin';
import {
  expandedCommands,
  type CommandLine,
  type ShellTarget,
  type SimpleCommand,
  type Word,
} from './types';

/**
 * The dangerous-pattern table (L09 §5.7.4, step 21), the git-configuration writes of §5.9 (step
 * 17) and the recursive deletes of step 20. Matched against every simple command and every inner
 * command of an unwrapping wrapper, after alias resolution. A path operand that is not a literal,
 * or is absent, counts as outside the write roots.
 */

/** Program names of the table (normalised); an opaque line containing one is treated as matching. */
const DANGEROUS_NAMES = new Set([
  'rm',
  'git',
  'chmod',
  'chown',
  'dd',
  'diskutil',
  'format',
  'curl',
  'wget',
  ...SIGNAL_PROGRAMS,
  'shutdown',
  'reboot',
  'npm',
  'cargo',
  'twine',
  'gem',
  'find',
  'remove-item',
  'icacls',
  'takeown',
  'format-volume',
  'clear-disk',
  'remove-partition',
  'diskpart',
  'invoke-expression',
  'invoke-webrequest',
  'invoke-restmethod',
  'stop-computer',
  'restart-computer',
  'set-executionpolicy',
  'reg',
  'publish-module',
  'publish-script',
  'dotnet',
]);

const shortCluster = (text: string, letter: string) =>
  new RegExp(`^-[A-Za-z]*${letter}[A-Za-z]*$`).test(text);
/**
 * A GNU/getopt long option or any abbreviation of it (`--rec` for `--recursive`, `--forc=x` for
 * `--force`): ambiguous prefixes are counted too, which only ever asks more (adv-m3 #17).
 */
export const longOption = (text: string, full: string): boolean => {
  const name = text.split('=')[0] ?? text;
  return name.length > 2 && name.startsWith('--') && full.startsWith(name);
};
const hasArg = (args: readonly Word[], test: (t: string) => boolean) =>
  args.some((a) => test(a.text));

function gitDangerous(command: SimpleCommand): boolean {
  const git = gitSubcommand(command);
  if (!git) return false;
  const { sub, args } = git;
  if (sub === 'push') {
    return hasArg(
      args,
      (t) =>
        longOption(t, '--force') ||
        longOption(t, '--force-with-lease') ||
        longOption(t, '--force-if-includes') ||
        longOption(t, '--delete') ||
        longOption(t, '--mirror') ||
        shortCluster(t, '[fd]') ||
        (t.startsWith(':') && t.length > 1) ||
        t.startsWith('+'),
    );
  }
  if (sub === 'reset') return hasArg(args, (t) => longOption(t, '--hard'));
  if (sub === 'clean') return hasArg(args, (t) => longOption(t, '--force') || shortCluster(t, 'f'));
  return false;
}

function commandDangerous(command: SimpleCommand, line: CommandLine, judge: PathJudge): boolean {
  const name = command.base ?? '';
  const args = command.args;
  if (deletesOutside(command, judge)) return true;
  if (gitDangerous(command)) return true;
  if (
    (name === 'chmod' || name === 'chown') &&
    hasArg(args, (t) => longOption(t, '--recursive') || shortCluster(t, 'R'))
  )
    return true;
  if (name === 'icacls' && hasArg(args, (t) => /^\/t$/i.test(t))) return true;
  if (name === 'takeown' && hasArg(args, (t) => /^\/r$/i.test(t))) return true;
  if (
    [
      'dd',
      'diskutil',
      'format',
      'format-volume',
      'clear-disk',
      'remove-partition',
      'diskpart',
    ].includes(name) ||
    name.startsWith('mkfs')
  )
    return true;
  if (
    ['shutdown', 'reboot', 'stop-computer', 'restart-computer', 'set-executionpolicy'].includes(
      name,
    )
  )
    return true;
  if (name === 'reg' && args[0]?.text.toLowerCase() === 'delete') return true;
  if (signalsEverything(command)) return true;
  if (name === 'invoke-expression') return true;
  return (name === 'curl' || name === 'wget') && pipedIntoRunner(command, line);
}

/**
 * A later command of the same pipeline is, or unwraps to, a shell or an interpreter
 * (`curl … | sudo sh`, `wget -O- | env bash`; adv-m3 #17).
 */
function pipedIntoRunner(command: SimpleCommand, line: CommandLine): boolean {
  const top = line.commands.find((c) => c === command || expandedOf(c).includes(command));
  if (!top) return false;
  const at = line.commands.indexOf(top);
  return line.commands.some(
    (c, k) => k > at && c.pipeline === top.pipeline && expandedOf(c).some(runsItsInput),
  );
}

const expandedOf = (command: SimpleCommand): SimpleCommand[] => [
  command,
  ...command.inner.flatMap(expandedOf),
];

export interface DangerResult {
  dangerous: boolean;
  /** The line publishes a package, releases or deploys (adds class `publish`). */
  publish: boolean;
  /** It publishes a package, or pushes where nobody can tell: only Full access does not ask. */
  review: boolean;
}

/**
 * A literal argument that names a program of the table starts a command that may run: an unknown
 * program that executes its arguments (`strace rm -rf ~`, `caffeinate git push -f`) never hides
 * one from step 21. Asking for `echo rm -rf ~` in `full-access` is the accepted cost.
 */
function argumentCommands(command: SimpleCommand, target: ShellTarget): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  command.args.forEach((word, k) => {
    if (!word.literal) return;
    const base = programBase(word.text, target);
    if (!DANGEROUS_NAMES.has(base)) return;
    out.push({
      ...command,
      program: word,
      name: word.text,
      base,
      args: command.args.slice(k + 1),
      inner: [],
    });
  });
  return out;
}

/** The `-c` string of a lone `sh -c '…'` line (§5.7.1 exact argv), parsed like any line. */
function commandStringOf(line: CommandLine): CommandLine | null {
  const argv = line.exactArgv;
  const shell = line.commands[0]?.base ?? '';
  if (!argv || line.target !== 'posix' || !POSIX_SHELLS.has(shell)) return null;
  const flag = argv.findIndex((a, k) => k > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
  const text = flag < 0 ? undefined : argv[flag + 1];
  return text === undefined ? null : parseCommandLine(text, 'posix');
}

const patterned = (command: SimpleCommand, line: CommandLine, judge: PathJudge): boolean =>
  commandDangerous(command, line, judge) ||
  argumentCommands(command, line.target).some((arg) => commandDangerous(arg, line, judge));

/** An opaque line without an exact argv (§5.7.4, R5842). PowerShell lines are judged by words. */
function opaqueDangerous(line: CommandLine, judge: PathJudge): boolean {
  if (line.target === 'win32') return winHides(line);
  return opaqueDanger(line, judge, {
    names: DANGEROUS_NAMES,
    dangerous: patterned,
    parse: (text) => parseCommandLine(text, 'posix'),
    again: (inner, at) => dangerousCommand(inner, at).dangerous,
  });
}

/** `& $x`, `.Invoke()`, a .NET method or encoded text: the words do not say what runs. */
const WIN_HIDES = /(^|[\s;|(])[&.]\s*[$({"']|::|\.invoke|-e(nc|ncodedcommand|c)?\s|\biex\b/i;
const winHides = (line: CommandLine) =>
  line.raw === undefined ||
  line.commands.some((c) => !c.program?.literal) ||
  WIN_HIDES.test(line.raw) ||
  line.words.some((word) => DANGEROUS_NAMES.has(word.toLowerCase()));

export function dangerousCommand(line: CommandLine, judge: PathJudge): DangerResult {
  const commands = expandedCommands(line);
  const released = commands.map((c) => releases(c, line.target, judge));
  const packages = commands.some((c) => publishes(c, line.target));
  // A push whose branch cannot be told is shown to the person (R5742).
  const review = packages || released.includes('unsure');
  const publish = packages || released.includes('yes');
  const inner = commandStringOf(line);
  if (!line.opaque)
    return { dangerous: commands.some((c) => patterned(c, line, judge)), publish, review };
  const mentioned = mentionsPublish(line);
  const all = { publish: publish || mentioned, review: review || mentioned };
  // A rule cannot name what an opaque line runs. Whether it may destroy something is another
  // question, which its parts answer (R5842).
  if (!line.exactArgv) return { ...all, dangerous: opaqueDangerous(line, judge) };
  if (inner) {
    const within = dangerousCommand(inner, judge);
    return {
      dangerous: within.dangerous,
      publish: all.publish || within.publish,
      review: all.review || within.review,
    };
  }
  const top = line.commands[0];
  // `cmd` reads `/cdel` as `/c del` and drops each caret.
  const said = (text: string) =>
    top?.base === 'cmd' ? text.replace(/^\/[ck]/i, '').replaceAll('^', '') : text;
  const argWords = (top?.args ?? []).flatMap((w) => lineWords(said(w.text), line.target));
  const named = top?.inner.length === 0 && argWords.some((w) => DANGEROUS_NAMES.has(w));
  return { ...all, dangerous: named || commands.some((c) => patterned(c, line, judge)) };
}

/** Step 17: `git config` setting, adding, replacing or unsetting a key, or `-e`; or `> .git/…`. */
export function writesGitConfig(line: CommandLine, judge: PathJudge): boolean {
  for (const command of expandedCommands(line)) {
    const git = gitSubcommand(command);
    if (git?.sub === 'config') {
      const args = git.args;
      if (
        hasArg(
          args,
          (t) =>
            [
              '--add',
              '--replace-all',
              '--unset',
              '--unset-all',
              '-e',
              '--edit',
              '--rename-section',
              '--remove-section',
            ].includes(t) || /^(set|unset|edit|rename-section|remove-section)$/.test(t),
        )
      )
        return true;
      const positional = args.filter((a) => !a.text.startsWith('-'));
      if (positional.length >= 2) return true;
    }
    for (const redirect of command.redirects) {
      if (redirect.op === '<' || redirect.op === '2>&1' || !redirect.target) continue;
      const target = redirect.target;
      if (hasGitComponent(target.text)) return true;
      if (target.literal && judge.insideGit(judge.resolve(target.text))) return true;
    }
  }
  return false;
}

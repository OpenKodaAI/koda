import { RuleMatcherSchema, type RuleMatcher } from '@koda/contracts/entities/guardrails';
import { KodaError } from '../../kernel';
import { exactRunner } from '../argv/grammar';
import { programBase } from '../argv/command';
import { normaliseWinParameter, normaliseWinProgram } from '../argv/pwsh-aliases';
import { handedOnAsWritten, type ShellTarget, type SimpleCommand } from '../argv/types';
import { isWrapperProgram } from '../argv/wrappers';
import { globBase, globMatches, toSlashes } from './glob';

/**
 * Rule matchers (L09 §5.7.1): validation (`rule.invalid_matcher`, `rule.too_broad`) and the
 * per-kind match functions. Matching never uses substrings: commands compare tokens, hosts
 * compare labels, paths go through the compiled glob.
 */

export interface MatchEnv {
  /** The user's home directory (realpath), for `~` in globs. */
  home: string;
  /** macOS and Windows compare paths case-insensitively. */
  caseInsensitive: boolean;
}

export interface RuleShape {
  effect: 'allow' | 'ask';
  matcher: RuleMatcher;
  toolName: string | null;
  appliesUnattended: boolean;
}

/** Tools a `tool` matcher may not name: `shell` and tools whose classes depend on arguments. */
export interface ToolNameCheck {
  dynamicClasses(toolName: string): boolean;
}

const HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const invalid = (detail: string) => new KodaError('rule.invalid_matcher', { detail });
const tooBroad = (detail: string) => new KodaError('rule.too_broad', { detail });

export function expandHome(glob: string, home: string): string {
  if (glob === '~') return home;
  if (glob.startsWith('~/') || glob.startsWith('~\\')) return `${home}/${glob.slice(2)}`;
  return glob;
}

function isAncestorOrSelf(base: string, of: string, caseInsensitive: boolean): boolean {
  const a = caseInsensitive ? base.toLowerCase() : base;
  const b = caseInsensitive ? of.toLowerCase() : of;
  return a === b || b.startsWith(a.endsWith('/') ? a : `${a}/`);
}

export type PathRule = Extract<RuleMatcher, { kind: 'path' | 'literal_path' }>;

export function isPathRule(m: RuleMatcher): m is PathRule {
  return m.kind === 'path' || m.kind === 'literal_path';
}

/** A path glob that covers `/`, `~`, a drive root, or an ancestor of `~`. */
export function pathTooBroad(m: PathRule, env: MatchEnv): boolean {
  const base =
    m.kind === 'path'
      ? globBase(expandHome(m.glob, env.home))
      : toSlashes(expandHome(m.path, env.home));
  if (base === '' || base === '/' || /^[A-Za-z]:\/?$/.test(base)) return true;
  return isAncestorOrSelf(base, toSlashes(env.home), env.caseInsensitive);
}

/** A literal script is the first operand. Later words are script data, never interpreter options. */
function tooBroadTail(base: string, args: readonly string[]): boolean {
  if (exactRunner(base, args)) return true;
  const script = args[0];
  if (script && !script.startsWith('-') && !/[?*$]/.test(script)) {
    if (/^(?:python|pypy)[0-9.]*$/.test(base) && /\.pyw?$/.test(script)) return false;
    if (/^node(?:js)?$/.test(base) && /\.[cm]?js$/.test(script)) return false;
  }
  return isWrapperProgram(base);
}

/** Validates a rule's fields; throws `rule.invalid_matcher` or `rule.too_broad`. */
export function validateRule(rule: RuleShape, env: MatchEnv, tools: ToolNameCheck): RuleMatcher {
  const parsed = RuleMatcherSchema.safeParse(rule.matcher);
  if (!parsed.success) throw invalid('matcher shape');
  const m = parsed.data;
  if (rule.appliesUnattended && rule.effect !== 'allow') throw invalid('applies_unattended on ask');
  if (m.kind === 'tool') {
    if (!rule.toolName) throw invalid('tool matcher without toolName');
    if (rule.toolName === 'shell' || tools.dynamicClasses(rule.toolName)) {
      throw invalid('tool matcher for shell or a dynamic-class tool');
    }
  } else if (rule.toolName) {
    throw invalid('toolName on a non-tool matcher');
  }
  if (m.kind === 'command') {
    if (/\s/.test(m.program)) throw invalid('program with whitespace');
    // The basename decides (`/usr/bin/env` is `env`; adv-m3 #7), on both spellings.
    const posix = programBase(m.program, 'posix');
    const win = programBase(m.program, 'win32');
    if (m.rest === 'any' && (tooBroadTail(posix, m.args) || tooBroadTail(win, m.args)))
      throw tooBroad('wrapper with rest any');
  }
  if (isPathRule(m) && pathTooBroad(m, env)) throw tooBroad('path glob');
  if (m.kind === 'host') {
    if (m.host === '*' || (m.host.startsWith('*') && !m.host.startsWith('*.')))
      throw tooBroad('host');
    if (!HOST.test(m.host)) throw invalid('host');
  }
  return m;
}

// ------------------------------------------------------------------------------------------

/**
 * Allow rules compare the program as written (a bare name matches only bare names, a path only
 * that path); ask rules compare basenames, so `/usr/bin/git push` meets an ask rule for `git`
 * and an ask rule for `/usr/bin/git` meets `git` (adv-m3 #7).
 */
function sameProgram(
  rule: string,
  command: SimpleCommand,
  target: ShellTarget,
  effect: 'allow' | 'ask',
): boolean {
  if (command.name === null || command.base === null) return false;
  if (effect === 'ask') return programBase(rule, target) === command.base;
  if (target === 'win32') return normaliseWinProgram(rule) === command.name;
  return rule === command.name;
}

function sameArg(rule: string, word: string, program: string, target: ShellTarget): boolean {
  if (target !== 'win32') return rule === word;
  if (rule.startsWith('-') || word.startsWith('-')) {
    return normaliseWinParameter(program, rule) === normaliseWinParameter(program, word);
  }
  return rule.toLowerCase() === word.toLowerCase();
}

/**
 * `argv[0]` equals `program`, `argv[1..n]` equal `args` token by token, `rest` decides the tail.
 * For an allow rule the matched tokens must be literal and no word may be opaque (`npm test
 * ${x:-$(curl …)}` never matches `npm test`; adv-m3 #2); an ask rule matches as widely as it can.
 */
export function commandMatches(
  m: Extract<RuleMatcher, { kind: 'command' }>,
  command: SimpleCommand,
  target: ShellTarget,
  effect: 'allow' | 'ask' = 'allow',
): boolean {
  if (!sameProgram(m.program, command, target, effect)) return false;
  if (command.args.length < m.args.length) return false;
  const strict = effect === 'allow';
  if (strict && (command.program?.opaque || command.args.some((w) => w.opaque))) return false;
  for (let i = 0; i < m.args.length; i++) {
    const word = command.args[i];
    if (!word || (strict && !handedOnAsWritten(word, target))) return false;
    const arg = m.args[i] ?? '';
    const equal =
      strict && m.rest === 'none'
        ? arg === word.text
        : sameArg(arg, word.text, command.base ?? '', target);
    if (!equal) return false;
  }
  return m.rest === 'any' || command.args.length === m.args.length;
}

/** An `ask` rule also matches an opaque line containing its program as a word. */
export function opaqueLineMentions(
  program: string,
  words: readonly string[],
  target: ShellTarget,
): boolean {
  return words.includes(programBase(program, target));
}

export function pathMatches(
  m: PathRule,
  abs: string,
  access: PathRule['access'],
  env: MatchEnv,
): boolean {
  if (m.access !== access) return false;
  if (m.kind === 'literal_path') {
    const base = toSlashes(expandHome(m.path, env.home));
    const target = toSlashes(abs);
    if (m.scope === 'directory') return isAncestorOrSelf(base, target, env.caseInsensitive);
    return env.caseInsensitive ? base.toLowerCase() === target.toLowerCase() : base === target;
  }
  return globMatches(expandHome(m.glob, env.home), abs, { caseInsensitive: env.caseInsensitive });
}

export function hostMatches(m: Extract<RuleMatcher, { kind: 'host' }>, host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (m.host.startsWith('*.')) return h.endsWith(m.host.slice(1)) && h.length > m.host.length - 1;
  return h === m.host;
}

export interface Recipient {
  integrationId: string;
  accountId: string;
  target: string;
}

export function recipientMatches(
  m: Extract<RuleMatcher, { kind: 'recipient' }>,
  r: Recipient,
): boolean {
  return (
    m.integrationId === r.integrationId && m.accountId === r.accountId && m.target === r.target
  );
}

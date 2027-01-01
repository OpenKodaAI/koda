import type { GuardrailRule, RuleFields, RuleMatcher } from './types';

export type RuleKind = RuleMatcher['kind'];
export type PathAccess = Extract<RuleMatcher, { kind: 'path' }>['access'];

/** What the editor holds: every kind keeps its text, so switching back loses nothing. */
export interface RuleDraft {
  effect: RuleFields['effect'];
  /** `''` for every agent. */
  agentId: string;
  kind: RuleKind;
  command: string;
  anyRest: boolean;
  glob: string;
  path: string;
  scope: 'file' | 'directory';
  access: PathAccess;
  host: string;
  toolName: string;
  unattended: boolean;
}

export const NEW_KINDS = ['command', 'path', 'literal_path', 'host', 'tool'] as const;

/** Program and arguments as typed in a terminal; undefined while a quote is open. */
export function splitWords(text: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (const char of text) {
    if (quote) {
      if (char === quote) quote = undefined;
      else word = (word ?? '') + char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? '') + char;
  }
  if (quote) return undefined;
  return word === undefined ? words : [...words, word];
}

/** The inverse of `splitWords`: quotes only the words that need it. */
export function joinWords(words: readonly string[]): string {
  const quoted = (word: string) =>
    word
      .split('"')
      .map((part) => `"${part}"`)
      .join(`'"'`);
  return words.map((word) => (word && !/[\s"']/.test(word) ? word : quoted(word))).join(' ');
}

export function newRuleDraft(): RuleDraft {
  return {
    effect: 'ask',
    agentId: '',
    kind: 'command',
    command: '',
    anyRest: false,
    glob: '',
    path: '',
    scope: 'file',
    access: 'read',
    host: '',
    toolName: '',
    unattended: false,
  };
}

export function ruleDraft(rule: GuardrailRule): RuleDraft {
  const { matcher } = rule;
  const draft: RuleDraft = {
    ...newRuleDraft(),
    effect: rule.effect,
    agentId: rule.agentId ?? '',
    kind: matcher.kind,
    toolName: rule.toolName ?? '',
    unattended: rule.appliesUnattended,
  };
  switch (matcher.kind) {
    case 'command':
      return {
        ...draft,
        command: joinWords([matcher.program, ...matcher.args]),
        anyRest: matcher.rest === 'any',
      };
    case 'path':
      return { ...draft, glob: matcher.glob, access: matcher.access };
    case 'literal_path':
      return { ...draft, path: matcher.path, scope: matcher.scope, access: matcher.access };
    case 'host':
      return { ...draft, host: matcher.host };
    default:
      return draft;
  }
}

/** The matcher of the draft, or undefined while something is missing. */
function matcherOf(draft: RuleDraft, kept: RuleMatcher | undefined): RuleMatcher | undefined {
  switch (draft.kind) {
    case 'command': {
      const [program, ...args] = splitWords(draft.command) ?? [];
      return program
        ? { kind: 'command', program, args, rest: draft.anyRest ? 'any' : 'none' }
        : undefined;
    }
    case 'path': {
      const glob = draft.glob.trim();
      return glob ? { kind: 'path', glob, access: draft.access } : undefined;
    }
    case 'literal_path': {
      const path = draft.path.trim();
      return path
        ? { kind: 'literal_path', path, scope: draft.scope, access: draft.access }
        : undefined;
    }
    case 'host': {
      const host = draft.host.trim().toLowerCase();
      return host ? { kind: 'host', host } : undefined;
    }
    case 'tool':
      return draft.toolName ? { kind: 'tool' } : undefined;
    // Who a message may go to is picked on an approval or in an automation; it stays as it is.
    case 'recipient':
      return kept?.kind === 'recipient' ? kept : undefined;
  }
}

export function ruleFields(draft: RuleDraft, rule?: GuardrailRule): RuleFields | undefined {
  const matcher = matcherOf(draft, rule?.matcher);
  if (!matcher) return undefined;
  return {
    effect: draft.effect,
    agentId: draft.agentId ? (draft.agentId as RuleFields['agentId']) : null,
    matcher,
    toolName: draft.kind === 'tool' ? draft.toolName : null,
    // Only an allowing rule can hold while nobody is there (L09 §5.7).
    appliesUnattended: draft.effect === 'allow' && draft.unattended,
  };
}

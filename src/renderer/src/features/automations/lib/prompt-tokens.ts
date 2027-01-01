/**
 * Plain-text syntax of an automation's instructions:
 * - `@Nova` mentions an agent (by name, case-insensitive, whole names only);
 * - `@/release-notes` asks the agent to load a skill (by its slug; the older `@skill:release-notes`
 *   still reads as a skill and `normalizeSkillTokens` rewrites it);
 * - `{{date}}` is a variable filled in when the automation runs.
 * Everything else is plain text. Unknown mentions stay plain text.
 */

export interface PromptAgentRef {
  id: string;
  name: string;
}

export interface PromptSkillRef {
  id: string;
  /** Slug, e.g. `release-notes`. */
  name: string;
}

export interface PromptRefs {
  agents: PromptAgentRef[];
  skills: PromptSkillRef[];
}

export type PromptSegment =
  | { kind: 'text'; text: string }
  | { kind: 'agent'; text: string; id: string }
  | { kind: 'skill'; text: string; id: string }
  | { kind: 'variable'; text: string; name: string };

/** What follows `@` in a skill token. Two characters, so the field can draw the icon over `@/`. */
export const SKILL_PREFIX = '/';
const LEGACY_SKILL_PREFIX = 'skill:';

export const agentToken = (name: string) => `@${name}`;
export const skillToken = (slug: string) => `@${SKILL_PREFIX}${slug}`;

/**
 * U+2060 WORD JOINER. The instructions field puts one after each `-` inside a skill token so the
 * textarea (which cannot be told not to wrap part of its text) never breaks a token at its
 * hyphens. It only lives in the field: `withoutJoiners` takes it out before the text is stored.
 */
export const JOINER = '\u2060';

// `@` must start the text or follow something that is not part of a word (so `me@nova.dev` is
// not a mention). Variables are `{{ name }}` with letters, digits, `_` and `.`.
const TOKEN =
  /\{\{\s*([\p{L}\p{N}_.]+)\s*\}\}|(?<![\p{L}\p{N}_@])@(\/[\p{L}\p{N}_\u2060-]+|skill:[\p{L}\p{N}_\u2060-]+|[\p{L}\p{N}_]+)/gu;

/** The slug of a skill token's body (`/release-notes` or `skill:release-notes`), or null. */
function skillSlug(body: string): string | null {
  const lower = body.toLowerCase();
  const prefix = lower.startsWith(SKILL_PREFIX)
    ? SKILL_PREFIX
    : lower.startsWith(LEGACY_SKILL_PREFIX)
      ? LEGACY_SKILL_PREFIX
      : null;
  return prefix === null ? null : withoutJoiners(lower.slice(prefix.length));
}

/** Splits instructions into text, agent mentions, skill mentions and variables. */
export function tokenizePrompt(text: string, refs: PromptRefs): PromptSegment[] {
  const agents = new Map(refs.agents.map((agent) => [agent.name.toLowerCase(), agent]));
  const skills = new Map(refs.skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const segments: PromptSegment[] = [];
  let last = 0;
  const push = (segment: PromptSegment, at: number) => {
    if (at > last) segments.push({ kind: 'text', text: text.slice(last, at) });
    segments.push(segment);
    last = at + segment.text.length;
  };
  for (const match of text.matchAll(TOKEN)) {
    const raw = match[0];
    const at = match.index;
    if (match[1] !== undefined) {
      push({ kind: 'variable', text: raw, name: match[1] }, at);
      continue;
    }
    const body = match[2] ?? '';
    const slug = skillSlug(body);
    if (slug !== null) {
      const skill = skills.get(slug);
      if (skill) push({ kind: 'skill', text: raw, id: skill.id }, at);
      continue;
    }
    const agent = agents.get(body.toLowerCase());
    if (agent) push({ kind: 'agent', text: raw, id: agent.id }, at);
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

/** The slug a skill segment shows (no `@/`, no joiners). */
export function skillLabel(segment: { text: string }): string {
  return skillSlug(segment.text.slice(1)) ?? segment.text;
}

/** Rewrites older `@skill:slug` tokens as `@/slug`. */
export function normalizeSkillTokens(text: string): string {
  return text.replace(/(?<![\p{L}\p{N}_@])@skill:(?=[\p{L}\p{N}_-])/giu, `@${SKILL_PREFIX}`);
}

/** The stored text: the field's joiners taken out. */
export function withoutJoiners(text: string): string {
  return text.replaceAll(JOINER, '');
}

/** The text as the field shows it: a joiner after each `-` inside known skill tokens. */
export function withJoiners(text: string, refs: PromptRefs): string {
  return tokenizePrompt(withoutJoiners(text), refs)
    .map((segment) =>
      segment.kind === 'skill' ? segment.text.replaceAll('-', `-${JOINER}`) : segment.text,
    )
    .join('');
}

/**
 * An edit made on the field's text (joiners, plus maybe a token just completed without them) as
 * stored text and as the field must now show it, with the caret in both.
 */
export function settleEdit(next: TextEdit, refs: PromptRefs) {
  const text = withoutJoiners(next.text);
  const caret = withoutJoiners(next.text.slice(0, next.caret)).length;
  const shown = withJoiners(text, refs);
  return { text, caret, shown, shownCaret: withJoiners(text.slice(0, caret), refs).length };
}

/** Agents and skills a prompt mentions, once each, in order of first mention. */
export function promptReferences(text: string, refs: PromptRefs) {
  const segments = tokenizePrompt(text, refs);
  const ids = (kind: 'agent' | 'skill') => [
    ...new Set(segments.flatMap((segment) => (segment.kind === kind ? [segment.id] : []))),
  ];
  return { agentIds: ids('agent'), skillIds: ids('skill') };
}

/** An `@` being typed right before the caret. */
export interface MentionTrigger {
  /** Index of the `@`. */
  start: number;
  /** Text typed after `@`, without the `/` (or older `skill:`) prefix. */
  query: string;
  /** `skill` once `@/` has been typed; otherwise both agents and skills are offered. */
  scope: 'all' | 'skill';
}

/** Finds an open `@mention` right before the caret, or null. */
export function findMentionTrigger(text: string, caret: number): MentionTrigger | null {
  const before = text.slice(0, caret);
  const match = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_:/-]*)$/u.exec(before);
  if (!match) return null;
  const typed = match[1] ?? '';
  const start = caret - typed.length - 1;
  for (const prefix of [SKILL_PREFIX, LEGACY_SKILL_PREFIX]) {
    if (typed.toLowerCase().startsWith(prefix)) {
      const query = typed.slice(prefix.length);
      if (query.includes('/') || query.includes(':')) return null;
      return { start, query, scope: 'skill' };
    }
  }
  if (typed.includes(':') || typed.includes('/')) return null;
  return { start, query: typed, scope: 'all' };
}

export interface MentionCandidate {
  name: string;
  /** Other text that also matches (role, skill title). */
  keywords?: string;
}

/** Name prefix first, then name contains, then keywords. Keeps the given order within a rank. */
export function filterCandidates<T extends MentionCandidate>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const rank = (item: T) => {
    const name = item.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    if ((item.keywords ?? '').toLowerCase().includes(q)) return 2;
    return -1;
  };
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
}

export interface TextEdit {
  text: string;
  caret: number;
}

/** Replaces the typed `@query` (from `start` to the caret) with `token` and one space. */
export function completeMention(
  text: string,
  start: number,
  caret: number,
  token: string,
): TextEdit {
  const after = text.slice(caret).replace(/^ /, '');
  const replacement = `${token} `;
  return { text: text.slice(0, start) + replacement + after, caret: start + replacement.length };
}

/**
 * Inserts `snippet` over the selection, adding a space before it when it would otherwise glue
 * onto a word (so a mention stays a mention).
 */
export function insertAt(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  snippet: string,
): TextEdit {
  const before = text.slice(0, selectionStart);
  const pad = before.length > 0 && !/\s$/.test(before) && snippet.startsWith('@') ? ' ' : '';
  const inserted = pad + snippet;
  return {
    text: before + inserted + text.slice(selectionEnd),
    caret: selectionStart + inserted.length,
  };
}

/*
 * Tokens are atomic in the field: the caret never rests inside one, a selection that cuts one
 * grows to cover it, arrows step over a whole token and Backspace/Delete remove it in one go.
 */

/** Where a token sits: `start` is its first character, `end` is just past its last. */
export interface TokenRange {
  start: number;
  end: number;
  kind: Exclude<PromptSegment['kind'], 'text'>;
}

/** The ranges of every token among `segments`, in order. */
export function tokenRanges(segments: PromptSegment[]): TokenRange[] {
  const ranges: TokenRange[] = [];
  let at = 0;
  for (const segment of segments) {
    const end = at + segment.text.length;
    if (segment.kind !== 'text') ranges.push({ start: at, end, kind: segment.kind });
    at = end;
  }
  return ranges;
}

const inside = (ranges: TokenRange[], position: number) =>
  ranges.find((range) => position > range.start && position < range.end);

export interface TextSelection {
  start: number;
  end: number;
}

/**
 * A collapsed caret inside a token moves to the nearest edge (the end on a tie); each end of a
 * selection that cuts a token moves outwards so the whole token is selected.
 */
export function normalizeSelection(ranges: TokenRange[], selection: TextSelection): TextSelection {
  const { start, end } = selection;
  if (start === end) {
    const range = inside(ranges, start);
    if (!range) return selection;
    const caret = start - range.start < range.end - start ? range.start : range.end;
    return { start: caret, end: caret };
  }
  return { start: inside(ranges, start)?.start ?? start, end: inside(ranges, end)?.end ?? end };
}

/** One step left or right from `position`, over a whole token when the next character is in one. */
export function stepPosition(
  ranges: TokenRange[],
  position: number,
  direction: 'left' | 'right',
  length: number,
): number {
  if (direction === 'left') {
    const range = ranges.find((r) => r.end === position);
    return range ? range.start : Math.max(0, position - 1);
  }
  const range = ranges.find((r) => r.start === position);
  return range ? range.end : Math.min(length, position + 1);
}

/**
 * Backspace right after a token (or Delete right before one) removes the whole token. Returns
 * null when the key should act normally (nothing to remove, or a selection is being deleted).
 */
export function deleteToken(
  text: string,
  ranges: TokenRange[],
  selection: TextSelection,
  key: 'Backspace' | 'Delete',
): TextEdit | null {
  if (selection.start !== selection.end) return null;
  const caret = selection.start;
  const range = ranges.find((r) => (key === 'Backspace' ? r.end === caret : r.start === caret));
  if (!range) return null;
  return { text: text.slice(0, range.start) + text.slice(range.end), caret: range.start };
}

const WORD = /^[\p{L}\p{N}_:/-]$/u;
const WORD_OR_AT = /^[\p{L}\p{N}_@]$/u;

/**
 * Typing right against an `@` token would glue onto it and turn it back into plain text
 * (`@Nova` + `x` = `@Novax`). Such a character gets a space between it and the token instead.
 * Returns null when the character can be typed normally.
 */
export function typeBesideToken(
  text: string,
  ranges: TokenRange[],
  selection: TextSelection,
  char: string,
): TextEdit | null {
  if (selection.start !== selection.end) return null;
  const caret = selection.start;
  const mention = (range: TokenRange) => range.kind === 'agent' || range.kind === 'skill';
  if (WORD.test(char) && ranges.some((r) => mention(r) && r.end === caret)) {
    return { text: `${text.slice(0, caret)} ${char}${text.slice(caret)}`, caret: caret + 2 };
  }
  if (WORD_OR_AT.test(char) && ranges.some((r) => mention(r) && r.start === caret)) {
    return { text: `${text.slice(0, caret)}${char} ${text.slice(caret)}`, caret: caret + 1 };
  }
  return null;
}

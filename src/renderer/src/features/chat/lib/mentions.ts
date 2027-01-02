/** What `@` can name besides an agent (L19 §5.1.2). */
export type ReferenceKind = 'integration' | 'server' | 'task' | 'knowledge';

/** What a mention needs from an agent, or from another thing that `@` names. */
export interface MentionTarget {
  id: string;
  name: string;
  /** Absent for an agent. */
  reference?: ReferenceKind;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `@Name` at the start or after whitespace or an opening bracket, ending at a word boundary. An
 * agent comes before anything else with `@`, as the Core reads it, and the longest name first.
 */
function mentionPattern(targets: readonly MentionTarget[]): RegExp | null {
  if (targets.length === 0) return null;
  const names = [...targets]
    .sort(
      (a, b) =>
        Number(a.reference !== undefined) - Number(b.reference !== undefined) ||
        b.name.length - a.name.length,
    )
    .map((target) => escapeRegExp(target.name))
    .join('|');
  return new RegExp(`(^|[\\s(])@(${names})(?![\\p{L}\\p{N}_-])`, 'giu');
}

function byName<T extends MentionTarget>(targets: readonly T[], name: string): T | undefined {
  const same = targets.filter((target) => target.name.toLowerCase() === name.toLowerCase());
  return same.find((target) => target.reference === undefined) ?? same[0];
}

/** Agents mentioned in a message, in the order they first appear. */
export function mentionedAgents<T extends MentionTarget>(text: string, targets: readonly T[]): T[] {
  const pattern = mentionPattern(targets);
  if (!pattern) return [];
  const found: T[] = [];
  for (const match of text.matchAll(pattern)) {
    const target = byName(targets, match[2] ?? '');
    if (target && !found.includes(target)) found.push(target);
  }
  return found;
}

/** Link target the markdown renderer turns into a mention chip. */
export const MENTION_HREF = '#mention:';

/** A name can hold characters that are markdown. */
const plain = (name: string) => name.replace(/[\\[\]*_`~<>|]/g, '\\$&');

/**
 * Turns `@nova` into a markdown link `[@Nova](#mention:nova)` so the renderer can draw a mention,
 * leaving code spans and fenced code untouched.
 */
export function linkMentions(markdown: string, targets: readonly MentionTarget[]): string {
  const pattern = mentionPattern(targets);
  if (!pattern || !markdown.includes('@')) return markdown;
  // Odd parts are code: fenced blocks or inline spans.
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(pattern, (whole, lead: string, name: string) => {
            const target = byName(targets, name);
            return target ? `${lead}[@${plain(target.name)}](${MENTION_HREF}${target.id})` : whole;
          }),
    )
    .join('');
}

/** The id in a mention link, or undefined for any other link. */
export function mentionId(href: string | undefined): string | undefined {
  return href?.startsWith(MENTION_HREF) ? href.slice(MENTION_HREF.length) : undefined;
}

/** Where a recognised `@Name` sits in plain text: `start` is the `@`, `end` is past the name. */
export interface MentionRange<T extends MentionTarget = MentionTarget> {
  start: number;
  end: number;
  target: T;
}

/** Every recognised mention in plain text, in order. */
export function mentionRanges<T extends MentionTarget>(
  text: string,
  targets: readonly T[],
): MentionRange<T>[] {
  const pattern = mentionPattern(targets);
  if (!pattern || !text.includes('@')) return [];
  const ranges: MentionRange<T>[] = [];
  for (const match of text.matchAll(pattern)) {
    const target = byName(targets, match[2] ?? '');
    if (!target) continue;
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    ranges.push({ start, end: start + 1 + (match[2]?.length ?? 0), target });
  }
  return ranges;
}

/** Plain text cut into text runs and mentions, for inline rendering. */
export type MentionSegment<T extends MentionTarget = MentionTarget> =
  { kind: 'text'; text: string } | { kind: 'mention'; text: string; target: T };

export function splitMentions<T extends MentionTarget>(
  text: string,
  targets: readonly T[],
): MentionSegment<T>[] {
  const segments: MentionSegment<T>[] = [];
  let at = 0;
  for (const range of mentionRanges(text, targets)) {
    if (range.start > at) segments.push({ kind: 'text', text: text.slice(at, range.start) });
    segments.push({
      kind: 'mention',
      text: text.slice(range.start, range.end),
      target: range.target,
    });
    at = range.end;
  }
  if (at < text.length) segments.push({ kind: 'text', text: text.slice(at) });
  return segments;
}

/**
 * Backspace right after a mention (or Delete right before one) removes the whole `@Name`.
 * Returns the new text and caret, or null when the key should act normally.
 */
export function deleteMention(
  text: string,
  caret: number,
  key: 'Backspace' | 'Delete',
  targets: readonly MentionTarget[],
): { text: string; caret: number } | null {
  const range = mentionRanges(text, targets).find((r) =>
    key === 'Backspace' ? r.end === caret : r.start === caret,
  );
  if (!range) return null;
  return { text: text.slice(0, range.start) + text.slice(range.end), caret: range.start };
}

/** Rewrites recognised mentions with the agent's own casing (`@nova` → `@Nova`); same length. */
export function canonicalMentions(text: string, targets: readonly MentionTarget[]): string {
  let out = text;
  for (const range of mentionRanges(text, targets)) {
    out = out.slice(0, range.start + 1) + range.target.name + out.slice(range.end);
  }
  return out;
}

/** A textarea selection: `start` ≤ `end`; `direction` says which edge moves with Shift. */
export interface TextSelection {
  start: number;
  end: number;
  direction?: 'forward' | 'backward' | 'none';
}

/** The mention that strictly contains `position` (not touching its edges), if any. */
const mentionAround = (ranges: MentionRange[], position: number) =>
  ranges.find((range) => range.start < position && position < range.end);

/**
 * Keeps a selection off the inside of mentions, so each `@Name` acts as one character:
 * a caret inside one moves to its nearest edge (the end on a tie), and a selection that cuts
 * one grows to cover it whole.
 */
export function snapSelection(
  text: string,
  selection: TextSelection,
  targets: readonly MentionTarget[],
): TextSelection {
  const ranges = mentionRanges(text, targets);
  const { start, end } = selection;
  if (start === end) {
    const range = mentionAround(ranges, start);
    if (!range) return selection;
    const caret = start - range.start < range.end - start ? range.start : range.end;
    return { ...selection, start: caret, end: caret };
  }
  return {
    ...selection,
    start: mentionAround(ranges, start)?.start ?? start,
    end: mentionAround(ranges, end)?.end ?? end,
  };
}

/**
 * Left/Right next to a mention steps over all of it (with Shift, the selection's moving edge
 * does). Returns the new selection, or null when the arrow should act normally.
 */
export function arrowOverMention(
  text: string,
  selection: TextSelection,
  key: 'ArrowLeft' | 'ArrowRight',
  extend: boolean,
  targets: readonly MentionTarget[],
): TextSelection | null {
  const collapsed = selection.start === selection.end;
  // Without Shift a selection just collapses to one of its edges, which are never inside one.
  if (!extend && !collapsed) return null;
  const backward = selection.direction === 'backward';
  const focus = backward ? selection.start : selection.end;
  const anchor = backward ? selection.end : selection.start;
  const range = mentionRanges(text, targets).find((r) =>
    key === 'ArrowRight' ? r.start === focus : r.end === focus,
  );
  if (!range) return null;
  const next = key === 'ArrowRight' ? range.end : range.start;
  if (!extend) return { start: next, end: next, direction: 'none' };
  return next < anchor
    ? { start: next, end: anchor, direction: 'backward' }
    : { start: anchor, end: next, direction: 'forward' };
}

/**
 * Typing or pasting `inserted` over `selection` without ever editing inside a mention: a
 * selection that cuts one replaces it whole, and text typed flush against one gets a space so the
 * mention keeps its boundaries (`@Nova` + `x` → `@Nova x`). Returns null when the browser's own
 * insertion is already safe.
 */
export function insertAroundMentions(
  text: string,
  selection: TextSelection,
  inserted: string,
  targets: readonly MentionTarget[],
): { text: string; caret: number } | null {
  const { start, end } = snapSelection(text, selection, targets);
  const ranges = mentionRanges(text, targets);
  const lead = ranges.some((r) => r.end === start) && /^[\p{L}\p{N}_-]/u.test(inserted) ? ' ' : '';
  const trail =
    inserted !== '' && ranges.some((r) => r.start === end) && !/[\s(]$/.test(inserted) ? ' ' : '';
  if (!lead && !trail && start === selection.start && end === selection.end) return null;
  const body = lead + inserted;
  return {
    text: text.slice(0, start) + body + trail + text.slice(end),
    caret: start + body.length,
  };
}

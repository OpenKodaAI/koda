/** An `@` being typed right before the caret. */
export interface MentionQuery {
  /** Text typed after `@`. */
  query: string;
  /** Index of the `@` in the text. */
  start: number;
}

/**
 * Finds an open `@mention` right before the caret: `@` at the start or after whitespace or an
 * opening bracket, followed by name characters only.
 */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s([{])@([\p{L}\p{N}_.-]*)$/u.exec(before);
  if (!match) return null;
  const query = match[2] ?? '';
  return { query, start: caret - query.length - 1 };
}

export interface Mentionable {
  id: string;
  name: string;
  /** Extra text that also matches (role). */
  keywords?: string;
}

/**
 * Agents matching the query: name prefix first, then name contains, then keyword matches.
 * Keeps the given order within each rank.
 */
export function filterMentionables<T extends Mentionable>(items: T[], query: string): T[] {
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

/** Replaces `@query` with `@Name ` and returns the new text and caret. */
export function insertMention(
  text: string,
  mention: MentionQuery,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const replacement = `@${name} `;
  const after = text.slice(caret).replace(/^ /, '');
  return {
    text: text.slice(0, mention.start) + replacement + after,
    caret: mention.start + replacement.length,
  };
}

export type MentionSegment =
  { kind: 'text'; text: string } | { kind: 'mention'; text: string; id: string };

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits text into plain runs and `@Name` mentions of known agents (case-insensitive, whole
 * names only: `@novak` is not `@Nova`, and `me@nova.dev` is not a mention).
 */
export function splitMentions(text: string, people: Mentionable[]): MentionSegment[] {
  if (people.length === 0 || !text.includes('@')) return text ? [{ kind: 'text', text }] : [];
  const byName = new Map(people.map((person) => [person.name.toLowerCase(), person]));
  const names = [...people]
    .sort((a, b) => b.name.length - a.name.length)
    .map((person) => escape(person.name));
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}_@])@(${names.join('|')})(?![\\p{L}\\p{N}_])`,
    'giu',
  );
  const segments: MentionSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index + (match[1]?.length ?? 0);
    const person = byName.get((match[2] ?? '').toLowerCase());
    if (!person) continue;
    if (at > last) segments.push({ kind: 'text', text: text.slice(last, at) });
    const raw = text.slice(at, at + 1 + (match[2]?.length ?? 0));
    segments.push({ kind: 'mention', text: raw, id: person.id });
    last = at + raw.length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

/** Ids of the agents a text mentions, once each, in order of first mention. */
export function mentionedIds(text: string, people: Mentionable[]): string[] {
  return [
    ...new Set(
      splitMentions(text, people).flatMap((segment) =>
        segment.kind === 'mention' ? [segment.id] : [],
      ),
    ),
  ];
}

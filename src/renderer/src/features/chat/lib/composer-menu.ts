export type TriggerKind = 'mention' | 'command';

export interface ComposerTrigger {
  kind: TriggerKind;
  /** Text typed after the trigger character. */
  query: string;
  /** Index of the trigger character in the text. */
  start: number;
}

/**
 * Finds an open `@mention` or `/command` right before the caret.
 * `/` only counts at the very start of the message; `@` after a space or at the start.
 */
export function detectTrigger(text: string, caret: number): ComposerTrigger | null {
  const before = text.slice(0, caret);
  const command = /^\/([\w-]*)$/.exec(before);
  if (command) return { kind: 'command', query: command[1] ?? '', start: 0 };
  const mention = /(^|\s)@([\w.\-/]*)$/.exec(before);
  if (mention) {
    const query = mention[2] ?? '';
    return { kind: 'mention', query, start: caret - query.length - 1 };
  }
  return null;
}

export interface MenuEntry {
  id: string;
  /** What gets matched and inserted. */
  value: string;
  /** Extra text that also matches (role, description, path). */
  keywords?: string;
}

/**
 * Filters entries by query, case-insensitively: prefix matches on the value first, then other
 * matches on the value, then keyword matches. Keeps the original order within each rank.
 */
export function filterEntries<T extends MenuEntry>(entries: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const ranked: { entry: T; rank: number; index: number }[] = [];
  entries.forEach((entry, index) => {
    const value = entry.value.toLowerCase();
    const rank = value.startsWith(q)
      ? 0
      : value.split(/[\s/._-]/).some((part) => part.startsWith(q))
        ? 1
        : value.includes(q)
          ? 2
          : (entry.keywords ?? '').toLowerCase().includes(q)
            ? 3
            : -1;
    if (rank >= 0) ranked.push({ entry, rank, index });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ entry }) => entry);
}

/** Replaces the trigger and query with the chosen value and returns the new text and caret. */
export function applyEntry(
  text: string,
  trigger: ComposerTrigger,
  caret: number,
  insert: string,
): { text: string; caret: number } {
  const prefix = trigger.kind === 'command' ? '/' : '@';
  const replacement = `${prefix}${insert} `;
  const next = text.slice(0, trigger.start) + replacement + text.slice(caret);
  return { text: next, caret: trigger.start + replacement.length };
}

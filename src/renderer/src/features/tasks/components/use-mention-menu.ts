import { useMemo, useState, type KeyboardEvent } from 'react';
import type { Agent } from '@/domain';
import { roleLabel } from '@/shared/lib/role-label';
import { filterMentionables, findMentionQuery, insertMention } from '../lib/mentions';

const MAX = 6;

/** Drives the `@` menu of a text field: which agents match, the active row and the keys. */
export function useMentionMenu(text: string, caret: number, agents: Agent[]) {
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState({ key: '', index: 0 });
  const mention = findMentionQuery(text, caret);
  const people = useMemo(
    () =>
      agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        keywords: `${agent.role} ${roleLabel(agent.role)}`,
        agent,
      })),
    [agents],
  );
  const matches = mention ? filterMentionables(people, mention.query).slice(0, MAX) : [];
  const open = mention !== null && mention.start !== dismissed && matches.length > 0;
  const key = mention ? `${mention.start}:${mention.query}` : '';
  const index = active.key === key ? Math.min(active.index, matches.length - 1) : 0;

  const choose = (agent: Agent | undefined) =>
    agent && mention ? insertMention(text, mention, caret, agent.name) : null;

  /** Returns true when the menu handled the key. */
  const onKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    apply: (next: { text: string; caret: number }) => void,
  ): boolean => {
    if (!open) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive({ key, index: (index + step + matches.length) % matches.length });
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const next = choose(matches[index]?.agent);
      if (next) apply(next);
      return true;
    }
    return false;
  };

  return {
    open,
    agents: matches.map((match) => match.agent),
    activeIndex: index,
    setActiveIndex: (i: number) => setActive({ key, index: i }),
    choose,
    onKeyDown,
    /** Closes the menu until a new `@` is typed. */
    dismiss: () => setDismissed(mention?.start ?? null),
  };
}

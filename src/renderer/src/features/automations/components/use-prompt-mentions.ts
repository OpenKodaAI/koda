import { useMemo, useState, type KeyboardEvent } from 'react';
import type { Agent, Skill } from '@/domain';
import { roleLabel } from '@/shared/lib/role-label';
import {
  agentToken,
  completeMention,
  filterCandidates,
  findMentionTrigger,
  skillToken,
  type TextEdit,
} from '../lib/prompt-tokens';

export type MentionOption =
  | { kind: 'agent'; id: string; name: string; keywords: string; agent: Agent }
  | { kind: 'skill'; id: string; name: string; keywords: string; skill: Skill };

const MAX_AGENTS = 5;
const MAX_SKILLS = 6;

/**
 * Drives the `@` menu of the instructions field: which agents and skills match what is typed
 * after `@` (only skills after `@/`), the active row and the keys.
 */
export function usePromptMentions(text: string, caret: number, agents: Agent[], skills: Skill[]) {
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState({ key: '', index: 0 });
  const trigger = findMentionTrigger(text, caret);
  // Once the `@` is gone, a new one at the same place opens the menu again.
  if (trigger === null && dismissed !== null) setDismissed(null);

  const agentOptions = useMemo<MentionOption[]>(
    () =>
      agents.map((agent) => ({
        kind: 'agent',
        id: agent.id,
        name: agent.name,
        keywords: `${agent.role} ${roleLabel(agent.role)}`,
        agent,
      })),
    [agents],
  );
  const skillOptions = useMemo<MentionOption[]>(
    () =>
      skills.map((skill) => ({
        kind: 'skill',
        id: skill.id,
        name: skill.name,
        keywords: `${skill.title} ${skill.description}`,
        skill,
      })),
    [skills],
  );

  const options = trigger
    ? [
        ...(trigger.scope === 'all'
          ? filterCandidates(agentOptions, trigger.query).slice(0, MAX_AGENTS)
          : []),
        ...filterCandidates(skillOptions, trigger.query).slice(
          0,
          trigger.scope === 'skill' ? MAX_SKILLS + MAX_AGENTS : MAX_SKILLS,
        ),
      ]
    : [];
  const open = trigger !== null && trigger.start !== dismissed && options.length > 0;
  const key = trigger ? `${trigger.start}:${trigger.scope}:${trigger.query}` : '';
  const activeIndex = active.key === key ? Math.min(active.index, options.length - 1) : 0;

  const choose = (option: MentionOption | undefined): TextEdit | null => {
    if (!option || !trigger) return null;
    const token = option.kind === 'agent' ? agentToken(option.name) : skillToken(option.name);
    return completeMention(text, trigger.start, caret, token);
  };

  /** Returns true when the menu handled the key. */
  const onKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    apply: (next: TextEdit) => void,
  ): boolean => {
    if (!open) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive({ key, index: (activeIndex + step + options.length) % options.length });
      return true;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      const next = choose(options[activeIndex]);
      if (next) apply(next);
      return true;
    }
    return false;
  };

  return {
    open,
    /** Index of the `@` the menu completes. */
    start: trigger?.start ?? null,
    options,
    activeIndex,
    setActiveIndex: (index: number) => setActive({ key, index }),
    choose,
    onKeyDown,
    /** Closes the menu until a new `@` is typed. */
    dismiss: () => setDismissed(trigger?.start ?? null),
  };
}

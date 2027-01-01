import { useMemo } from 'react';
import type { Agent, Skill } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { tokenizePrompt } from '../lib/prompt-tokens';
import { PromptToken } from './PromptToken';

export interface PromptTextProps {
  text: string;
  agents: Agent[];
  skills: Skill[];
  className?: string;
}

/** Read-only instructions with the same highlighted tokens as the editor. */
export function PromptText({ text, agents, skills, className }: PromptTextProps) {
  const byId = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const segments = useMemo(() => tokenizePrompt(text, { agents, skills }), [text, agents, skills]);
  return (
    <p className={cn('text-sm leading-5 wrap-break-word whitespace-pre-wrap text-fg', className)}>
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <PromptToken
            key={index}
            segment={segment}
            agent={segment.kind === 'agent' ? byId.get(segment.id) : undefined}
            variant="text"
          />
        ),
      )}
    </p>
  );
}

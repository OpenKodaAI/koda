import { MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Agent, AgentMood } from '@/domain';
import { StatusDot, Tooltip } from '@/design-system/primitives';
import { Mascot, mascotPalette } from '@/design-system/mascots';
import { isBusyMood, useAgentLive } from '@/shared/agents';
import { roleLabel } from '@/shared/lib/role-label';
import { moodTone } from '../lib/moods';

export interface AgentCardProps {
  agent: Agent;
  paused?: boolean;
}

/** Calm moods wake up and look at the pointer while the character is hovered. */
const wakeOnHover: AgentMood[] = ['idle', 'sleeping', 'success'];

/**
 * One teammate of the team portrait: the character, its name, and what it does now or, while it
 * rests, what it is for.
 */
export function AgentCard({ agent, paused = false }: AgentCardProps) {
  const { t } = useTranslation('agents');
  const [hovered, setHovered] = useState(false);
  const live = useAgentLive(agent);
  const mood: AgentMood = paused
    ? 'sleeping'
    : hovered && wakeOnHover.includes(live.mood)
      ? 'idle'
      : live.mood;
  const state = paused ? t('list.paused') : t(`common:mood.${live.mood}`);
  const telling = isBusyMood(live.mood) || live.mood === 'waiting' || live.mood === 'error';
  const line = paused ? state : telling ? (live.activity ?? state) : roleLabel(agent.role);

  return (
    <article
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="group relative h-full"
    >
      <Link
        to={`/agents/${agent.id}`}
        className="flex h-full flex-col items-center gap-3 rounded-3xl px-4 pt-5 pb-5 text-center transition-colors duration-(--duration-base) hover:bg-hover"
      >
        <span
          className="flex size-32 items-center justify-center rounded-full transition-transform duration-(--duration-base) ease-out group-hover:-translate-y-1"
          style={{
            background: `radial-gradient(circle at 50% 55%, ${mascotPalette(agent.mascot.hue).soft}, transparent 70%)`,
          }}
        >
          <Mascot spec={agent.mascot} mood={mood} size={104} />
        </span>
        <span className="flex w-full min-w-0 flex-col items-center gap-0.5">
          <span className="flex max-w-full items-center gap-2">
            <StatusDot
              tone={paused ? 'neutral' : moodTone[live.mood]}
              // The line under the name says it too when there is something to say.
              label={line === state ? undefined : state}
              className="shrink-0"
            />
            <span className="truncate text-base font-medium text-fg">{agent.name}</span>
          </span>
          <span className="line-clamp-2 text-sm text-balance text-fg-muted">{line}</span>
        </span>
      </Link>
      <Tooltip content={t('list.chatWith', { name: agent.name })}>
        <Link
          to={`/chat/dm-${agent.id}`}
          aria-label={t('list.chatWith', { name: agent.name })}
          className="absolute top-3 right-3 inline-flex size-control-md items-center justify-center rounded-full text-fg-muted opacity-0 transition-[opacity,background-color,color] duration-(--duration-fast) group-hover:opacity-100 hover:bg-control-hover hover:text-fg focus-visible:opacity-100 touch:opacity-100"
        >
          <MessageSquare strokeWidth={1.75} className="size-4" />
        </Link>
      </Tooltip>
    </article>
  );
}

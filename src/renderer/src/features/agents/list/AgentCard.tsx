import { MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Agent, AgentMood } from '@/domain';
import { StatusDot, Tooltip } from '@/design-system/primitives';
import { Mascot, mascotPalette } from '@/design-system/mascots';
import { useAgentLive } from '@/shared/agents';
import { cn } from '@/shared/lib/cn';
import { moodTone } from '../lib/moods';
import { AgentModelIcon } from '../common/AgentModelIcon';
import { roleLabel } from '@/shared/lib/role-label';

export interface AgentCardProps {
  agent: Agent;
  modelName?: string;
  paused?: boolean;
}

/** Calm moods wake up and look at the pointer while the card is hovered. */
const wakeOnHover: AgentMood[] = ['idle', 'sleeping', 'success'];

/** Gallery card: big mascot with its state under it, then name + role, one sentence and the model. */
export function AgentCard({ agent, modelName, paused = false }: AgentCardProps) {
  const { t } = useTranslation('agents');
  const [hovered, setHovered] = useState(false);
  const live = useAgentLive(agent).mood;
  const mood: AgentMood = paused
    ? 'sleeping'
    : hovered && wakeOnHover.includes(live)
      ? 'idle'
      : live;
  const palette = mascotPalette(agent.mascot.hue);

  return (
    <article
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="group relative h-full rounded-xl border border-line bg-surface transition-colors duration-(--duration-fast) ease-out hover:border-line-strong"
    >
      <Link
        to={`/agents/${agent.id}`}
        className="flex h-full gap-4 rounded-xl p-4 outline-none focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1 py-0.5">
          <span className="flex min-w-0 items-baseline gap-2 pr-6">
            <span className="truncate text-base font-medium text-fg">{agent.name}</span>
            <span className="truncate text-sm text-fg-muted">{roleLabel(agent.role)}</span>
          </span>
          <span className="line-clamp-2 text-sm text-fg-secondary">{agent.description}</span>
          <span className="mt-auto flex min-w-0 items-center gap-1.5 pt-1 text-xs text-fg-muted">
            <AgentModelIcon modelId={agent.modelId} providerId={agent.providerId} />
            <span className="truncate">{modelName ?? agent.modelId}</span>
          </span>
        </span>
        {/* First to the eye, last to a screen reader: the name comes before the state. */}
        <span className="order-first flex w-24 shrink-0 flex-col items-center gap-1.5">
          <span
            className="flex size-20 items-center justify-center rounded-2xl"
            style={{
              background: `radial-gradient(circle at 50% 50%, ${palette.soft}, transparent 72%)`,
            }}
          >
            <Mascot spec={agent.mascot} mood={mood} size={76} />
          </span>
          {/* The state belongs to the character, and has the whole column: it is never cut. */}
          <span className="flex items-center gap-1.5 text-xs whitespace-nowrap text-fg-muted">
            <StatusDot tone={paused ? 'neutral' : moodTone[live]} className="shrink-0" />
            {paused ? t('list.paused') : t(`common:mood.${live}`)}
          </span>
        </span>
      </Link>
      <Tooltip content={t('list.chatWith', { name: agent.name })}>
        <Link
          to={`/chat/dm-${agent.id}`}
          aria-label={t('list.chatWith', { name: agent.name })}
          className={cn(
            'absolute top-3 right-3 inline-flex size-control-sm items-center justify-center rounded-md text-fg-muted outline-none',
            'opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring',
          )}
        >
          <MessageSquare strokeWidth={1.75} className="size-4" />
        </Link>
      </Tooltip>
    </article>
  );
}

import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { StatusDot } from '@/design-system/primitives';
import { Mascot, mascotPalette } from '@/design-system/mascots';
import { useAgentLive } from '@/shared/agents';
import { moodTone } from '../lib/moods';
import { roleLabel } from '@/shared/lib/role-label';

export interface AgentIdentityHeaderProps {
  agent: Agent;
}

/** Big mascot on a soft halo, then name + role, and one status line (mood · what it is doing). */
export function AgentIdentityHeader({ agent }: AgentIdentityHeaderProps) {
  const { t } = useTranslation('agents');
  const palette = mascotPalette(agent.mascot.hue);
  const { mood, activity } = useAgentLive(agent);
  const tone = moodTone[mood];
  return (
    <div className="flex items-center gap-4 px-1">
      <div
        className="rounded-3xl flex size-24 shrink-0 items-center justify-center"
        style={{
          background: `radial-gradient(circle at 50% 50%, ${palette.soft}, transparent 72%)`,
        }}
      >
        <Mascot spec={agent.mascot} mood={mood} size={88} label={agent.name} />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="truncate text-lg font-medium">{agent.name}</h2>
          <span className="truncate text-sm text-fg-muted">{roleLabel(agent.role)}</span>
        </div>
        <p className="flex min-w-0 items-start gap-1.5 text-sm text-fg-secondary">
          <StatusDot tone={tone} label={t(`common:mood.${mood}`)} className="mt-1.5 shrink-0" />
          <span className="line-clamp-2">{activity ?? t(`common:mood.${mood}`)}</span>
        </p>
      </div>
    </div>
  );
}

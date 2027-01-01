import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { StatusDot } from '@/design-system/primitives';
import { useAgentLive, useAgentWorkingCount } from '@/shared/agents';
import type { AgentView } from '@/services';
import { moodTone } from '../lib/moods';

/** What the agent is doing now: a dot, its activity in a few words, and how many tasks run. */
export function AgentStatusLine({ agent }: { agent: Agent & { state?: AgentView['state'] } }) {
  const { t } = useTranslation('agents');
  const { mood, activity } = useAgentLive(agent);
  const working = useAgentWorkingCount(agent);
  const paused = agent.state === 'paused';
  const state = paused ? t('list.paused') : t(`common:mood.${mood}`);
  return (
    <p className="flex min-w-0 items-center gap-2 text-sm text-fg-muted">
      <StatusDot tone={paused ? 'neutral' : moodTone[mood]} label={state} className="shrink-0" />
      <span className="truncate">{paused ? state : (activity ?? state)}</span>
      {working > 0 ? (
        <span className="shrink-0 tabular">{t('list.working', { count: working })}</span>
      ) : null}
    </p>
  );
}

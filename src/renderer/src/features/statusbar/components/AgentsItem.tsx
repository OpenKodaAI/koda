import { Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent, AgentMood } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { AnimatedNumber, Button, StatusGlyph, toast } from '@/design-system/primitives';
import { isStarting, useLiveSessions } from '@/features/computer';
import { runCommand } from '@/services';
import { cn } from '@/shared/lib/cn';
import { formatDuration } from '@/shared/lib/format';
import { useReducedMotion } from '@/shared/preferences';
import { useNow } from '@/shared/live';
import { PopoverSection } from './PopoverSection';
import { StatusItem } from './StatusItem';

export interface RunningAgent {
  /** The id the screens route an agent by. */
  agentId: string;
  /** Absent while the agent list does not know this agent: the row is then unnamed. */
  agent?: Agent;
  /** Live mood, for the fallback line when the agent gives no activity. */
  mood: AgentMood;
  activity: string;
  startedAt: number;
  /** The run the Core counts for this agent (`runs.stop` takes it). */
  runId: string;
}

export interface AgentsItemProps {
  running: RunningAgent[];
  /** The snapshot's count of running agents; `null` until it arrives (a dash, never a made-up 0). */
  count: number | null;
  measure?: boolean;
}

/** `● 4 running` with a pulsing dot; the popover lists who is working and lets you stop them. */
export function AgentsItem({ running, count, measure }: AgentsItemProps) {
  const { t } = useTranslation('statusbar');
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const now = useNow(15_000);
  const list = running;
  const live = useLiveSessions(list.length > 0);
  /** What the agent has in its hands counts more than the words of its last step (L23 §9). */
  const holds = (runId: string) => {
    const own = live.filter((session) => session.runId === runId && !isStarting(session));
    if (own.some(({ kind }) => kind === 'desktop')) return t('agents.screen');
    return own.length > 0 ? t('agents.browser') : undefined;
  };

  /**
   * `runs.stop` is immediate and final: stopping is a safety control, never deferred (L06 §5.3).
   * Undo is the honest equivalent: the stopped run runs again (`runs.retry`, L06 §5.7).
   */
  const stop = (name: string, runId: string) => {
    void runCommand('runs.stop', { runId: runId as `run_${string}` }).then(
      () =>
        toast({
          title: t('agents.stopped', { name }),
          action: {
            label: t('common:actions.undo'),
            onClick: () =>
              void runCommand('runs.retry', { runId: runId as `run_${string}` }).catch(
                () => undefined,
              ),
          },
        }),
      () => undefined,
    );
  };

  return (
    <StatusItem
      measure={measure}
      popover={
        <PopoverSection title={t('agents.title')} className="flex flex-col gap-1 px-1.5 pb-1.5">
          {count === 0 && list.length === 0 ? (
            <p className="px-1.5 pb-1 text-xs text-fg-muted">{t('agents.none')}</p>
          ) : null}
          {list.map(({ agentId, agent, mood, activity, startedAt, runId }) => (
            <div
              key={agentId}
              className="group flex items-center gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-hover"
            >
              <button
                type="button"
                onClick={() => navigate(`/agents/${agentId}`)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none"
              >
                {agent ? (
                  <AgentAvatar agent={agent} size="md" ringClassName="ring-overlay" />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center">
                    <StatusGlyph status="working" size={20} />
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium text-fg">
                    {agent?.name ?? t('agents.unnamed')}
                  </span>
                  <span className="truncate text-xs text-fg-muted">
                    {holds(runId) ?? (activity || t(`common:mood.${mood}`))} ·{' '}
                    {t('agents.elapsed', { time: formatDuration((now - startedAt) / 1000) })}
                  </span>
                </span>
              </button>
              <Button
                size="sm"
                variant="outline"
                icon={<Square strokeWidth={2} className="size-2.5 fill-current" />}
                onClick={() => stop(agent?.name ?? t('agents.unnamed'), runId)}
              >
                {t('agents.stop')}
              </Button>
            </div>
          ))}
        </PopoverSection>
      }
    >
      <span className="relative flex size-2 items-center justify-center">
        {(count ?? 0) > 0 && !reduced && !measure ? (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-warning-mark opacity-60" />
        ) : null}
        <span
          className={cn(
            'relative size-1.5 rounded-full',
            (count ?? 0) > 0 ? 'bg-warning-mark' : 'bg-fg-faint',
          )}
        />
      </span>
      {count === null ? (
        <span>
          <span className="tabular">—</span> {t('agents.running')}
        </span>
      ) : measure ? (
        <span>{t('agents.label', { count })}</span>
      ) : (
        <span>
          <AnimatedNumber value={count} /> {t('agents.running')}
        </span>
      )}
    </StatusItem>
  );
}

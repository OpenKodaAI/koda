import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Reveal } from '@/design-system/motion';
import { useAgentLiveStore, resolveAgentLive } from '@/shared/agents';
import { formatMoney } from '@/shared/lib/format';
import type { HomeData } from '../hooks/use-home-data';
import { useShortWindow } from '../hooks/use-short-window';
import {
  activeTasks,
  openPullRequests,
  recentPipelines,
  summarizeAgents,
  tightestLimit,
} from '../lib/summary';
import { GitSection } from './GitSection';
import { HomeHeader } from './HomeHeader';
import { TasksSection } from './TasksSection';
import { TeamStage } from './TeamStage';

export interface HomeSummaryProps {
  data: HomeData;
  /** Ignore the live store (the fresh-workspace preview). */
  stillAgents?: boolean;
}

/**
 * The day from one load: the header line, the team side by side, then the work in two columns
 * (tasks and code). No surfaces: a hairline between the columns, and space for the rest.
 */
export function HomeSummary({ data, stillAgents = false }: HomeSummaryProps) {
  const { i18n } = useTranslation('home');
  const live = useAgentLiveStore((state) => state.live);
  const now = useMemo(() => new Date(), []);
  const short = useShortWindow();

  const active = useMemo(() => activeTasks(data.tasks), [data.tasks]);
  const agents = useMemo(
    () =>
      summarizeAgents(data.agents, (agent) =>
        stillAgents ? { mood: agent.mood } : resolveAgentLive(agent, live[agent.id]),
      ),
    [data.agents, live, stillAgents],
  );
  const limit = useMemo(() => tightestLimit(data.providers), [data.providers]);
  const pulls = useMemo(() => openPullRequests(data.pulls), [data.pulls]);
  const pipelines = useMemo(() => recentPipelines(data.pipelines), [data.pipelines]);
  const repoLabel = (repoId: string) => {
    const repo = data.repos.find((item) => item.id === repoId);
    return repo ? `${repo.owner}/${repo.name}` : repoId;
  };

  return (
    <div className="flex flex-col gap-5 [@media(min-height:860px)]:gap-8">
      <HomeHeader
        name={data.user.name}
        now={now}
        cost={formatMoney(
          data.status.todayCostUsd,
          { partial: data.status.today.unpricedRequests > 0 },
          i18n.language,
        )}
        limit={limit}
      />
      <Reveal index={1} delay={0.04} className="min-w-0">
        <TeamStage summary={agents} max={short ? 8 : 16} still={stillAgents} />
      </Reveal>
      <div className="grid gap-y-8 @3xl/home:grid-cols-2">
        <Reveal index={2} delay={0.04} className="min-w-0 @3xl/home:pr-8">
          <TasksSection
            counts={data.counts}
            active={active}
            agents={data.agents}
            workflow={data.workflow}
            max={short ? 6 : 9}
          />
        </Reveal>
        <Reveal
          index={3}
          delay={0.04}
          className="@container/work min-w-0 @3xl/home:border-l @3xl/home:border-line @3xl/home:pl-8"
        >
          <GitSection
            current={data.current}
            sourceControl={data.sourceControl}
            partialActivity={data.partialActivity}
            pulls={pulls}
            pipelines={pipelines}
            repoLabel={repoLabel}
            maxPulls={short ? 3 : 4}
            maxPipelines={short ? 2 : 3}
            now={now}
          />
        </Reveal>
      </div>
    </div>
  );
}

import { useMemo } from 'react';
import { Reveal } from '@/design-system/motion';
import { useLeadAgent } from '@/services';
import { useAgentLiveStore, resolveAgentLive } from '@/shared/agents';
import type { HomeData } from '../hooks/use-home-data';
import { useShortWindow } from '../hooks/use-short-window';
import { activeTasks, openPullRequests, recentPipelines, summarizeAgents } from '../lib/summary';
import { AskLine } from './AskLine';
import { GitSection } from './GitSection';
import { Greeting } from './Greeting';
import { TasksSection } from './TasksSection';
import { TeamStage } from './TeamStage';

export interface HomeSummaryProps {
  data: HomeData;
  /** Ignore the live store (the fresh-workspace preview). */
  stillAgents?: boolean;
}

/**
 * The day from one load: one line to say what you want, the team side by side, then the work in
 * two columns (tasks and code). Space does the grouping: no surface and no line.
 */
export function HomeSummary({ data, stillAgents = false }: HomeSummaryProps) {
  const live = useAgentLiveStore((state) => state.live);
  const now = useMemo(() => new Date(), []);
  const short = useShortWindow();
  const lead = useLeadAgent();

  const active = useMemo(() => activeTasks(data.tasks), [data.tasks]);
  const agents = useMemo(
    () =>
      summarizeAgents(data.agents, (agent) =>
        stillAgents ? { mood: agent.mood } : resolveAgentLive(agent, live[agent.id]),
      ),
    [data.agents, live, stillAgents],
  );
  const pulls = useMemo(() => openPullRequests(data.pulls), [data.pulls]);
  const pipelines = useMemo(() => recentPipelines(data.pipelines), [data.pipelines]);
  const repoLabel = (repoId: string) => {
    const repo = data.repos.find((item) => item.id === repoId);
    return repo ? `${repo.owner}/${repo.name}` : repoId;
  };

  return (
    <div className="flex flex-col gap-8 pt-2 [@media(min-height:860px)]:gap-12 [@media(min-height:860px)]:pt-6">
      <Reveal className="flex flex-col gap-4">
        <Greeting name={data.user.name} now={now} />
        <AskLine lead={lead} />
      </Reveal>
      <Reveal index={1} delay={0.04} className="min-w-0">
        <TeamStage summary={agents} max={short ? 8 : 16} still={stillAgents} />
      </Reveal>
      <div className="grid gap-x-16 gap-y-10 @3xl/home:grid-cols-2">
        <Reveal index={2} delay={0.04} className="min-w-0">
          <TasksSection
            counts={data.counts}
            active={active}
            agents={data.agents}
            workflow={data.workflow}
            max={short ? 5 : 7}
          />
        </Reveal>
        <Reveal index={3} delay={0.04} className="min-w-0">
          <GitSection
            current={data.current}
            sourceControl={data.sourceControl}
            partialActivity={data.partialActivity}
            pulls={pulls}
            pipelines={pipelines}
            repoLabel={repoLabel}
            maxPulls={short ? 3 : 4}
            maxPipelines={short ? 0 : 2}
            now={now}
          />
        </Reveal>
      </div>
    </div>
  );
}

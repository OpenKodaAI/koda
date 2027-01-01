import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { Agent } from '@/domain';
import { ListRow, SectionHeader } from '@/design-system/primitives';
import { AgentAvatar, mascotHueColor } from '@/design-system/mascots';
import { coreEntityId, useTaskCounts, useTaskList, type TaskListInput } from '@/services';
import { useStateName } from '../lib/use-state-name';
import { orderedStates } from '../lib/workflow';
import { useStates } from '../store/use-team-workflow';
import { ListEnd } from './ListEnd';
import { StateGlyph } from './StateGlyph';

export interface TasksSidePanelProps {
  agents: Agent[];
}

const WAITING: TaskListInput = {
  filters: { states: ['needs-you'] as NonNullable<TaskListInput['filters']>['states'] },
  limit: 20,
};

/** Right panel: counts by status, what waits on you, and who is carrying what. */
export function TasksSidePanel({ agents }: TasksSidePanelProps) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const nameOf = useStateName();
  const states = orderedStates(useStates());
  const needsYou = states.find((state) => state.category === 'needs-you');
  const counts = useTaskCounts().data;
  const byState: Partial<Record<string, number>> | undefined = counts?.byState;
  const byAgent: Partial<Record<string, number>> | undefined = counts?.openByAgent;
  const waiting = useTaskList(WAITING);
  const load = agents
    .map((agent) => ({ agent, count: byAgent?.[coreEntityId('agt', agent.id)] ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count);
  const max = Math.max(1, ...load.map((entry) => entry.count));

  return (
    <div className="flex flex-col gap-4 p-3">
      <section>
        <SectionHeader title={t('panel.overview')} />
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 px-2">
          {states.map((state) => (
            <div key={state.id} className="flex h-7 items-center gap-2">
              <StateGlyph state={state} />
              <dt className="min-w-0 flex-1 truncate text-xs text-fg-secondary">{nameOf(state)}</dt>
              <dd className="text-sm text-fg tabular">
                {byState ? (byState[state.id] ?? 0) : '—'}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <SectionHeader title={t('panel.waiting')} count={counts?.needsYou} />
        {waiting.status === 'ready' && waiting.items.length === 0 ? (
          <p className="px-2 text-xs text-fg-muted">{t('panel.nothingWaiting')}</p>
        ) : (
          waiting.items.map((task) => (
            <ListRow
              key={task.id}
              size="sm"
              leading={needsYou ? <StateGlyph state={needsYou} /> : null}
              title={task.title}
              meta={<span className="font-mono">{task.key}</span>}
              onClick={() => navigate(`/tasks/${task.id}`)}
            />
          ))
        )}
        <ListEnd lists={[waiting]} />
      </section>

      <section>
        <SectionHeader title={t('panel.workload')} />
        <ul className="flex flex-col gap-0.5 px-2">
          {load.map(({ agent, count }) => (
            <li key={agent.id}>
              <Link
                to={`/agents/${agent.id}`}
                className="-mx-1 flex h-8 items-center gap-2 rounded-md px-1 text-xs transition-colors duration-(--duration-fast) outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
              >
                <AgentAvatar agent={agent} size="sm" label={null} ringClassName="ring-canvas" />
                <span className="w-14 truncate text-fg-secondary">{agent.name}</span>
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                  <span
                    className="block h-full rounded-full"
                    style={{
                      width: `${(count / max) * 100}%`,
                      background: mascotHueColor(agent.mascot.hue),
                    }}
                  />
                </span>
                <span className="w-4 text-right text-fg-muted tabular">{count}</span>
                <span className="sr-only">{t('panel.openTasks', { count })}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

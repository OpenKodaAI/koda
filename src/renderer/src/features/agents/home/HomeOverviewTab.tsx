import { ListChecks } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { coreEntityId, useQuery, type AgentView } from '@/services';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { ComingSoon, EmptyState, Skeleton, Tooltip } from '@/design-system/primitives';
import { useTriggerLabel } from '@/features/automations';
import { translateMessage } from '@/shared/i18n/translate-message';
import { AgentIdentityHeader } from '../common/AgentIdentityHeader';
import { TriggerIcon } from '../common/TriggerIcon';
import { groupTasks, taskGroups } from '../lib/tasks';
import { formatFromNow } from '../lib/time';
import type { AgentTasks } from '../store/use-agent-tasks';
import { AgentTasksState } from './AgentTasksState';
import { HomeTaskGroup } from './HomeTaskGroup';
import { HomeStorageLine } from './HomeStorageLine';
import { PanelSection } from './PanelSection';

export interface HomeOverviewTabProps {
  agent: AgentView;
  tasks: AgentTasks;
  /** Context usage of the open conversation, rendered by the host. */
  contextUsage?: ReactNode;
}

export function HomeOverviewTab({ agent, tasks, contextUsage }: HomeOverviewTabProps) {
  const { t, i18n } = useTranslation('agents');
  const groups = groupTasks([...tasks.open, ...tasks.closed]);
  const all = useQuery('routines.list', { agentId: coreEntityId('agt', agent.id) });
  const routines = (all.data ?? []).filter((routine) => routine.enabled);
  const tools = agent.tools.filter((tool) => tool.access !== 'off');
  const triggerLabel = useTriggerLabel();

  return (
    <div className="flex flex-col gap-5">
      <AgentIdentityHeader agent={agent} />

      <PanelSection title={t('home.work')}>
        <AgentTasksState tasks={tasks}>
          {tasks.open.length + tasks.closed.length === 0 ? (
            <EmptyState
              size="sm"
              className="rounded-lg border border-dashed border-line py-5"
              icon={<ListChecks strokeWidth={1.75} className="size-5" />}
              title={t('home.noTasks')}
              description={t('home.noTasksHint', { name: agent.name })}
            />
          ) : (
            <div className="flex flex-col gap-3">
              {taskGroups.map((group) => (
                <HomeTaskGroup
                  key={group}
                  group={group}
                  tasks={groups[group]}
                  partial={group === 'closed' && tasks.closedList?.hasMore}
                  limit={group === 'closed' ? 2 : 5}
                />
              ))}
            </div>
          )}
        </AgentTasksState>
      </PanelSection>

      <PanelSection
        title={t('home.routines')}
        count={all.data && routines.length}
        action={
          <Link
            to={`/agents/${agent.id}?section=routines`}
            className="text-xs text-fg-muted hover:text-fg"
          >
            {t('common:actions.viewAll')}
          </Link>
        }
      >
        {all.status === 'unavailable' ? (
          <ComingSoon />
        ) : all.data === undefined ? (
          all.error ? (
            <p role="alert" className="px-2 text-xs text-fg-muted">
              {translateMessage(all.error.messageRef)}
            </p>
          ) : (
            <Skeleton className="mx-2 h-row" />
          )
        ) : routines.length === 0 ? (
          <p className="px-2 text-xs text-fg-muted">{t('home.noRoutines')}</p>
        ) : (
          <ul className="flex flex-col">
            {routines.map((routine) => (
              <li key={routine.id} className="flex h-row items-center gap-2 px-2 text-sm">
                <TriggerIcon
                  strokeWidth={1.75}
                  className="size-3.5 shrink-0 text-fg-muted"
                  kind={routine.trigger.kind}
                />
                <span className="min-w-0 flex-1 truncate" title={routine.name}>
                  {routine.name}
                </span>
                <span className="shrink-0 text-xs text-fg-muted tabular">
                  {routine.nextRunAt
                    ? formatFromNow(routine.nextRunAt, i18n.language)
                    : triggerLabel(routine)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </PanelSection>

      {contextUsage ? <PanelSection title={t('home.context')}>{contextUsage}</PanelSection> : null}

      <HomeStorageLine agent={agent} />

      <PanelSection title={t('home.tools')} count={tools.length}>
        <div className="flex flex-wrap gap-1.5 px-2">
          {tools.map((tool) => (
            <Tooltip key={tool.integrationId} content={brandLabel(tool.integrationId)}>
              <span
                role="img"
                aria-label={brandLabel(tool.integrationId)}
                className="flex size-8 items-center justify-center rounded-md border border-line bg-surface text-fg-secondary"
              >
                <BrandIcon brand={tool.integrationId} size={16} />
              </span>
            </Tooltip>
          ))}
          {tools.length === 0 ? <p className="text-xs text-fg-muted">{t('home.noTools')}</p> : null}
        </div>
      </PanelSection>
    </div>
  );
}

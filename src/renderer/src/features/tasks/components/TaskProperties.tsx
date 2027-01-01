import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import type { Agent } from '@/domain';
import type { TaskView } from '@/services';
import { Combobox, DatePicker, IconButton, Select } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { roleLabel } from '@/shared/lib/role-label';
import { eveningOf } from '../lib/due-day';
import { UNASSIGNED } from '../lib/filters';
import { priorities } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { stateOf } from '../lib/workflow';
import { editTask } from '../store/task-commands';
import { useStates } from '../store/use-team-workflow';
import { AssigneeAvatar } from './AssigneeAvatar';
import { asOption } from './assignee-option';
import { LabelPicker } from './LabelPicker';
import { LabelTags } from './LabelTags';
import { PriorityIcon } from './PriorityIcon';
import { PropertyButton, quietControl } from './PropertyButton';
import { StateGlyph } from './StateGlyph';
import { StatePicker } from './StatePicker';

export interface TaskPropertiesProps {
  task: TaskView;
  agents: Agent[];
}

function Row({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <>
      <label htmlFor={htmlFor} className="flex h-control-md items-center text-xs text-fg-muted">
        {label}
      </label>
      <div className={cn('min-w-0', className)}>{children}</div>
    </>
  );
}

/** Status, assignee, priority, labels and due date — every one editable in place. */
export function TaskProperties({ task, agents }: TaskPropertiesProps) {
  const { t } = useTranslation('tasks');
  const dates = useDates();
  const id = (field: string) => `task-${task.id}-${field}`;
  const navigate = useNavigate();
  const assignee = agents.find((agent) => agent.id === task.assigneeAgentId);
  const nameOf = useStateName();
  const state = stateOf(task, useStates());

  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-1 gap-y-0.5">
      <Row label={t('fields.status')} htmlFor={id('status')}>
        <StatePicker
          value={state.id}
          onChange={(stateId) => void editTask(task.id, { stateId })}
          trigger={
            <PropertyButton
              id={id('status')}
              aria-label={`${t('fields.status')}: ${nameOf(state)}`}
              className={quietControl}
            >
              <StateGlyph state={state} />
              <span className="truncate">{nameOf(state)}</span>
            </PropertyButton>
          }
        />
      </Row>
      <Row
        label={t('fields.assignee')}
        htmlFor={id('assignee')}
        className="flex items-center gap-1"
      >
        <Combobox
          id={id('assignee')}
          size="md"
          value={task.assigneeAgentId ?? UNASSIGNED}
          onValueChange={(value) =>
            void editTask(task.id, { assigneeAgentId: value === UNASSIGNED ? null : value })
          }
          searchPlaceholder={t('fields.searchAgents')}
          options={[
            ...agents.map((agent) => ({
              value: agent.id,
              label: agent.name,
              description: roleLabel(agent.role),
              icon: <AssigneeAvatar {...asOption} agent={agent} size="md" />,
              triggerIcon: <AssigneeAvatar {...asOption} agent={agent} size="sm" />,
            })),
            {
              value: UNASSIGNED,
              label: t('unassigned'),
              icon: <AssigneeAvatar {...asOption} agent={undefined} size="md" />,
              triggerIcon: <AssigneeAvatar {...asOption} agent={undefined} size="sm" />,
            },
          ]}
          className={quietControl}
        />
        {assignee ? (
          <IconButton
            size="md"
            label={t('fields.openAgent', { name: assignee.name })}
            onClick={() => navigate(`/agents/${assignee.id}`)}
          >
            <ArrowUpRight strokeWidth={1.75} />
          </IconButton>
        ) : null}
      </Row>
      <Row label={t('fields.priority')} htmlFor={id('priority')}>
        <Select
          id={id('priority')}
          size="md"
          value={task.priority}
          onValueChange={(priority) => void editTask(task.id, { priority })}
          options={priorities.map((priority) => ({
            value: priority,
            label: t(`priority.${priority}`),
            icon: <PriorityIcon priority={priority} />,
          }))}
          className={quietControl}
        />
      </Row>
      <Row label={t('fields.labels')} htmlFor={id('labels')}>
        <LabelPicker
          value={task.labels}
          onChange={(labels) => void editTask(task.id, { labels }, task.version)}
          trigger={
            <PropertyButton
              id={id('labels')}
              aria-label={`${t('fields.labels')}: ${task.labels.join(' ') || t('fields.addLabel')}`}
              className={cn(quietControl, 'h-auto min-h-control-md py-1')}
            >
              {task.labels.length > 0 ? (
                <LabelTags labels={task.labels} max={6} size="md" />
              ) : (
                <span className="text-fg-muted">{t('fields.addLabel')}</span>
              )}
            </PropertyButton>
          }
        />
      </Row>
      <Row label={t('fields.due')} htmlFor={id('due')}>
        <DatePicker
          id={id('due')}
          value={task.dueAt ? dates.dayKey(task.dueAt) : undefined}
          onValueChange={(day) =>
            void editTask(task.id, {
              dueAt: day ? eveningOf(dates, day) : null,
            })
          }
          placeholder={t('fields.noDue')}
          labels={{
            previousMonth: t('common:calendar.previousMonth'),
            nextMonth: t('common:calendar.nextMonth'),
            today: t('common:calendar.today'),
            clear: t('common:calendar.clear'),
          }}
          className={quietControl}
        />
      </Row>
    </div>
  );
}

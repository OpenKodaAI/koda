import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Combobox, Select } from '@/design-system/primitives';
import { roleLabel } from '@/shared/lib/role-label';
import { UNASSIGNED } from '../lib/filters';
import { priorities } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { AssigneeAvatar } from './AssigneeAvatar';
import { asOption } from './assignee-option';
import { LabelPicker } from './LabelPicker';
import { LabelTags } from './LabelTags';
import { PriorityIcon } from './PriorityIcon';
import { PropertyButton, quietControl } from './PropertyButton';
import { StateGlyph } from './StateGlyph';
import { StatePicker } from './StatePicker';
import { TaskPlace } from './TaskPlace';
import { AUTO, type NewTask } from './use-new-task';

const avatar = (agent: Agent | undefined) => ({
  icon: <AssigneeAvatar {...asOption} agent={agent} size="md" />,
  triggerIcon: <AssigneeAvatar {...asOption} agent={agent} size="sm" />,
});

/** What is already chosen for the task, in one line: who, how urgent, where it starts, its labels. */
export function NewTaskProperties({ task, agents }: { task: NewTask; agents: Agent[] }) {
  const { t } = useTranslation('tasks');
  const nameOf = useStateName();
  const { form, patch, lead, state } = task;
  return (
    <div className="-mx-3 flex flex-wrap items-center gap-y-1">
      <Combobox
        variant="plain"
        size="sm"
        aria-label={t('fields.assignee')}
        value={task.assignee}
        onValueChange={(assignee) => patch({ assignee })}
        searchPlaceholder={t('fields.searchAgents')}
        options={[
          ...(lead
            ? [
                {
                  value: AUTO,
                  label: t('newTask.letLead', { name: lead.name }),
                  description: t('newTask.letLeadHint', { name: lead.name }),
                  ...avatar(lead),
                },
              ]
            : []),
          ...agents.map((agent) => ({
            value: agent.id,
            label: agent.name,
            description: roleLabel(agent.role),
            ...avatar(agent),
          })),
          { value: UNASSIGNED, label: t('unassigned'), ...avatar(undefined) },
        ]}
      />
      <Select
        variant="plain"
        size="sm"
        className="mr-0"
        aria-label={t('fields.priority')}
        value={form.priority}
        onValueChange={(priority) => patch({ priority })}
        options={priorities.map((value) => ({
          value,
          label: t(`priority.${value}`),
          icon: <PriorityIcon priority={value} />,
        }))}
      />
      <StatePicker
        value={state.id}
        onChange={(stateId) => patch({ stateId })}
        trigger={
          <PropertyButton
            className={quietControl}
            aria-label={`${t('fields.status')}: ${nameOf(state)}`}
          >
            <StateGlyph state={state} />
            <span className="truncate">{nameOf(state)}</span>
          </PropertyButton>
        }
      />
      <LabelPicker
        value={form.labels}
        onChange={(labels) => patch({ labels })}
        trigger={
          <PropertyButton
            className={quietControl}
            aria-label={`${t('fields.labels')}: ${form.labels.join(' ') || t('fields.addLabel')}`}
          >
            {form.labels.length > 0 ? (
              <LabelTags
                labels={form.labels}
                max={form.labels.length}
                size="md"
                className="flex-nowrap overflow-hidden"
              />
            ) : (
              <span className="text-fg-muted">{t('fields.addLabel')}</span>
            )}
          </PropertyButton>
        }
      />
      <TaskPlace value={form.project} onChange={(project) => patch({ project })} />
    </div>
  );
}

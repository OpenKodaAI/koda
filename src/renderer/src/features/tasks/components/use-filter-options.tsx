import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { UNASSIGNED, type FilterKey } from '../lib/filters';
import { priorities, sources } from '../lib/meta';
import { useStateName } from '../lib/use-state-name';
import { groupLabels, orderedStates } from '../lib/workflow';
import { useLabels, useStates } from '../store/use-team-workflow';
import { StateGlyph } from './StateGlyph';
import { LabelDot } from './LabelDot';
import { AssigneeAvatar } from './AssigneeAvatar';
import { asOption } from './assignee-option';
import { PriorityIcon } from './PriorityIcon';
import { SourceGlyph } from './SourceGlyph';
import type { FilterOption } from './filter-option';

/** Options for each filter menu: the workflow's states and labels, the agents, priorities. */
export function useFilterOptions(
  /** Labels in use (`tasks.counts`): an imported task can carry one the team did not define. */
  used: string[],
  agents: Agent[],
): Record<FilterKey, FilterOption[]> {
  const { t } = useTranslation('tasks');
  const nameOf = useStateName();
  const states = orderedStates(useStates());
  const catalogue = useLabels();
  const known = new Set(catalogue.map((label) => label.name));
  return {
    states: states.map((state) => ({
      value: state.id,
      label: nameOf(state),
      icon: <StateGlyph state={state} />,
    })),
    assignees: [
      ...agents.map((agent) => ({
        value: agent.id,
        label: agent.name,
        icon: <AssigneeAvatar {...asOption} agent={agent} size="sm" />,
      })),
      {
        value: UNASSIGNED,
        label: t('unassigned'),
        icon: <AssigneeAvatar {...asOption} agent={undefined} size="sm" />,
      },
    ],
    priorities: priorities.map((priority) => ({
      value: priority,
      label: t(`priority.${priority}`),
      icon: <PriorityIcon priority={priority} />,
    })),
    labels: [
      ...groupLabels(catalogue).flatMap(({ group, labels }) =>
        labels.map((label) => ({
          value: label.name,
          label: group ? `${group} / ${label.name}` : label.name,
          icon: <LabelDot label={label.name} />,
        })),
      ),
      // Labels on imported tasks that the catalogue doesn't know yet.
      ...[...used]
        .sort((a, b) => a.localeCompare(b))
        .filter((name) => !known.has(name))
        .map((name) => ({ value: name, label: name, icon: <LabelDot label={name} /> })),
    ],
    sources: sources.map((source) => ({
      value: source,
      label: t(`source.${source}`),
      icon: <SourceGlyph source={source} />,
    })),
  };
}

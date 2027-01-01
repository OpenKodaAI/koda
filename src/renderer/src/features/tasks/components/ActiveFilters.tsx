import { useTranslation } from 'react-i18next';
import { Button, Tag } from '@/design-system/primitives';
import { Collapse } from '@/design-system/motion';
import { activeFilterCount, type FilterKey } from '../lib/filters';
import { useTasksView } from '../store/view-store';
import type { TasksToolbarProps } from './TasksToolbar';
import { useFilterOptions } from './use-filter-options';

const filterKeys: FilterKey[] = ['states', 'assignees', 'priorities', 'labels', 'sources'];

/** What the list leaves out now: a chip per filter that goes with one press. Nothing without one. */
export function ActiveFilters({ labels, agents }: TasksToolbarProps) {
  const { t } = useTranslation('tasks');
  const view = useTasksView();
  const options = useFilterOptions(labels, agents);
  return (
    <Collapse open={activeFilterCount(view.filters) > 0} className="shrink-0">
      <div className="flex flex-wrap items-center gap-1.5 px-6 pb-2">
        {filterKeys.flatMap((key) =>
          view.filters[key].map((value) => {
            const option = options[key].find((item) => item.value === value);
            const label = option?.label ?? value;
            return (
              <Tag
                key={`${key}:${value}`}
                onRemove={() => view.toggle(key, value as never)}
                removeLabel={t('filters.remove', { value: label })}
              >
                <span className="flex items-center gap-1.5">
                  {option?.icon}
                  {label}
                </span>
              </Tag>
            );
          }),
        )}
        <Button size="sm" variant="ghost" onClick={view.clearFilters}>
          {t('filters.clear')}
        </Button>
      </div>
    </Collapse>
  );
}

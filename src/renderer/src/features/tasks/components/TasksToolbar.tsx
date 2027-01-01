import { Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import {
  Button,
  IconButton,
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  PageToolbar,
  SearchInput,
  Switch,
  Tag,
} from '@/design-system/primitives';
import { activeFilterCount, type FilterKey, type GroupBy } from '../lib/filters';
import { useTasksView } from '../store/view-store';
import { FilterMenu } from './FilterMenu';
import { useFilterOptions } from './use-filter-options';

export interface TasksToolbarProps {
  /** Names of the labels in use. */
  labels: string[];
  agents: Agent[];
}

const filterKeys: FilterKey[] = ['states', 'assignees', 'priorities', 'labels', 'sources'];
const groupings: GroupBy[] = ['status', 'assignee', 'priority'];

/** Search, filter chips, group-by (list only) and the "show closed" toggle. */
export function TasksToolbar({ labels, agents }: TasksToolbarProps) {
  const { t } = useTranslation('tasks');
  const view = useTasksView();
  const options = useFilterOptions(labels, agents);
  const active = activeFilterCount(view.filters);

  return (
    <>
      {/* Wraps onto a second row when the page is narrow, so no filter is ever cut off. */}
      <PageToolbar className="h-auto min-h-10 flex-wrap gap-1.5 px-4 py-1.5 [&>*]:shrink-0">
        <SearchInput
          value={view.query}
          onValueChange={view.setQuery}
          placeholder={t('toolbar.search')}
          aria-label={t('toolbar.search')}
          size="sm"
          containerClassName="w-44"
        />
        <span className="mx-1 h-4 w-px bg-line" aria-hidden />
        {filterKeys.map((key) => (
          <FilterMenu
            key={key}
            label={t(`filters.${key}`)}
            options={options[key]}
            selected={view.filters[key]}
            onToggle={(value) => view.toggle(key, value as never)}
          />
        ))}
        <span className="flex-1" />
        {view.view === 'list' ? (
          <Menu
            align="end"
            trigger={
              // Icon-only so the toolbar fits; the current grouping is in the name and tooltip.
              <IconButton
                size="sm"
                label={t('toolbar.groupBy', { group: t(`groupBy.${view.groupBy}`) })}
                title={t('toolbar.groupBy', { group: t(`groupBy.${view.groupBy}`) })}
              >
                <Layers strokeWidth={1.75} />
              </IconButton>
            }
          >
            <MenuRadioGroup
              value={view.groupBy}
              onValueChange={(value) => view.setGroupBy(value as GroupBy)}
            >
              {groupings.map((grouping) => (
                <MenuRadioItem key={grouping} value={grouping}>
                  {t(`groupBy.${grouping}`)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </Menu>
        ) : null}
        <Switch
          size="sm"
          checked={view.showClosed}
          onCheckedChange={view.setShowClosed}
          label={
            <span className="text-xs whitespace-nowrap text-fg-secondary">
              {t('toolbar.showClosed')}
            </span>
          }
        />
      </PageToolbar>

      {active > 0 ? (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-6 py-2">
          {filterKeys.flatMap((key) =>
            view.filters[key].map((value) => {
              const option = options[key].find((item) => item.value === value);
              return (
                <Tag
                  key={`${key}:${value}`}
                  onRemove={() => view.toggle(key, value as never)}
                  removeLabel={t('filters.remove', { value: option?.label ?? value })}
                  className="bg-selected"
                >
                  <span className="text-fg-muted">{t(`filters.${key}`)}:</span>{' '}
                  {option?.label ?? value}
                </Tag>
              );
            }),
          )}
          <Button size="sm" variant="ghost" onClick={view.clearFilters} className="text-fg-muted">
            {t('filters.clear')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

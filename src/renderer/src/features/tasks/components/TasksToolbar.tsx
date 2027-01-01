import {
  Archive,
  CircleDot,
  CircleUser,
  Import,
  ListFilter,
  Rows3,
  Signal,
  Tag,
  Workflow,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Agent } from '@/domain';
import {
  Button,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  SearchInput,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { activeFilterCount, type FilterKey, type GroupBy } from '../lib/filters';
import { useTasksView } from '../store/view-store';
import { useFilterOptions } from './use-filter-options';

export interface TasksToolbarProps {
  /** Names of the labels in use. */
  labels: string[];
  agents: Agent[];
}

const filters = [
  { key: 'states', icon: CircleDot },
  { key: 'assignees', icon: CircleUser },
  { key: 'priorities', icon: Signal },
  { key: 'labels', icon: Tag },
  { key: 'sources', icon: Import },
] as const satisfies { key: FilterKey; icon: typeof Tag }[];
const groupings: GroupBy[] = ['status', 'assignee', 'priority'];

/** Search, and one menu with everything that decides which tasks are on the page and how. */
export function TasksToolbar({ labels, agents }: TasksToolbarProps) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const view = useTasksView();
  const options = useFilterOptions(labels, agents);
  const active = activeFilterCount(view.filters);

  return (
    <>
      <SearchInput
        value={view.query}
        onValueChange={view.setQuery}
        placeholder={t('toolbar.search')}
        aria-label={t('toolbar.search')}
        size="sm"
        containerClassName="w-44"
      />
      <Menu
        align="end"
        trigger={
          <Button
            size="sm"
            variant="ghost"
            icon={<ListFilter strokeWidth={1.75} />}
            className={cn(active > 0 && 'text-fg')}
          >
            {t('filters.title')}
            {active > 0 ? (
              <span className="rounded-full bg-control-press px-1.5 text-xs tabular">{active}</span>
            ) : null}
          </Button>
        }
      >
        {filters.map(({ key, icon: Icon }) => (
          <MenuSub key={key} label={t(`filters.${key}`)} icon={<Icon strokeWidth={1.75} />}>
            {options[key].map((option) => (
              <MenuCheckboxItem
                key={option.value}
                checked={(view.filters[key] as string[]).includes(option.value)}
                onCheckedChange={() => view.toggle(key, option.value as never)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {option.icon}
                  <span className="truncate">{option.label}</span>
                </span>
              </MenuCheckboxItem>
            ))}
          </MenuSub>
        ))}
        {active > 0 ? (
          <MenuItem icon={<X strokeWidth={1.75} />} onSelect={view.clearFilters}>
            {t('filters.clearAll')}
          </MenuItem>
        ) : null}
        <MenuSeparator />
        {view.view === 'list' ? (
          <MenuSub label={t('toolbar.groupBy')} icon={<Rows3 strokeWidth={1.75} />}>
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
          </MenuSub>
        ) : null}
        <MenuCheckboxItem checked={view.showClosed} onCheckedChange={view.setShowClosed}>
          <span className="flex items-center gap-2">
            <Archive strokeWidth={1.75} className="text-fg-muted" />
            {t('toolbar.showClosed')}
          </span>
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuItem
          icon={<Workflow strokeWidth={1.75} />}
          onSelect={() => void navigate('/tasks/workflow')}
        >
          {t('workflowLink')}
        </MenuItem>
      </Menu>
    </>
  );
}

import { LayoutGrid, List, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ArtifactType } from '@/domain';
import { Button, Checkbox, IconButton, SearchInput, Select } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { artifactSorts, type ArtifactSort } from '../lib/artifacts';

export type ArtifactView = 'grid' | 'list';

export interface ArtifactsToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  type: ArtifactType | 'all';
  types: ArtifactType[];
  onTypeChange: (value: ArtifactType | 'all') => void;
  sort: ArtifactSort;
  onSortChange: (value: ArtifactSort) => void;
  view: ArtifactView;
  onViewChange: (value: ArtifactView) => void;
  /** Selected items among the visible ones. */
  selectedCount: number;
  selectedBytes: number;
  visibleCount: number;
  onSelectAll: (all: boolean) => void;
  onDeleteSelected: () => void;
}

/** Search, type filter, sort and view; turns into the bulk bar while items are selected. */
export function ArtifactsToolbar(props: ArtifactsToolbarProps) {
  const { t } = useTranslation('agents');
  const all = props.selectedCount > 0 && props.selectedCount === props.visibleCount;

  if (props.selectedCount > 0) {
    return (
      <div
        role="toolbar"
        aria-label={t('artifacts.bulkLabel')}
        className="flex h-control-sm items-center gap-3"
      >
        <Checkbox
          checked={all ? true : 'indeterminate'}
          onCheckedChange={() => props.onSelectAll(!all)}
          aria-label={t('artifacts.selectAll')}
        />
        <span className="text-sm text-fg">
          {t('artifacts.selected', { count: props.selectedCount })}
          <span className="text-fg-muted"> · {formatBytes(props.selectedBytes)}</span>
        </span>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="secondary"
          icon={<Trash2 strokeWidth={1.75} />}
          onClick={props.onDeleteSelected}
          className="text-danger"
        >
          {t('common:actions.delete')}
        </Button>
        <IconButton
          size="sm"
          label={t('artifacts.clearSelection')}
          onClick={() => props.onSelectAll(false)}
        >
          <X strokeWidth={1.75} />
        </IconButton>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <SearchInput
        size="sm"
        value={props.search}
        onValueChange={props.onSearchChange}
        placeholder={t('artifacts.search')}
        aria-label={t('artifacts.search')}
        clearLabel={t('common:actions.clear')}
        containerClassName="w-full sm:w-56"
      />
      <span className="flex-1" />
      {/* With one kind of file there is nothing to filter. */}
      {props.types.length > 1 || props.type !== 'all' ? (
        <Select<ArtifactType | 'all'>
          variant="plain"
          size="sm"
          aria-label={t('artifacts.filterType')}
          value={props.type}
          onValueChange={props.onTypeChange}
          options={[
            { value: 'all', label: t('artifacts.allTypes') },
            ...props.types.map((type) => ({ value: type, label: t(`artifacts.types.${type}`) })),
          ]}
        />
      ) : null}
      <Select<ArtifactSort>
        variant="plain"
        size="sm"
        aria-label={t('common:actions.sort')}
        value={props.sort}
        onValueChange={props.onSortChange}
        options={artifactSorts.map((sort) => ({ value: sort, label: t(`artifacts.sort.${sort}`) }))}
      />
      <IconButton
        size="sm"
        label={t(props.view === 'grid' ? 'artifacts.list' : 'artifacts.grid')}
        title={t(props.view === 'grid' ? 'artifacts.list' : 'artifacts.grid')}
        onClick={() => props.onViewChange(props.view === 'grid' ? 'list' : 'grid')}
      >
        {props.view === 'grid' ? <List strokeWidth={1.75} /> : <LayoutGrid strokeWidth={1.75} />}
      </IconButton>
    </div>
  );
}

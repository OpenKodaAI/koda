import { Bot, Cpu, FolderGit2, ListFilter, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Fragment, type ReactNode } from 'react';
import { ModelIcon } from '@/design-system/brands';
import {
  Button,
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
} from '@/design-system/primitives';
import {
  coreEntityId,
  coreModelId,
  useAgentViews,
  useModelViews,
  useProviderViews,
} from '@/services';
import { useProjects } from '@/services/code';
import { activeFilterCount, type ReportFilters } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';

const ALL = '__all';
const icon = (Icon: typeof Bot) => <Icon strokeWidth={1.75} className="size-4" />;

/** Agent / Model / Project filters as radio sub-menus; models are grouped by provider with their icon. */
export function FilterMenu() {
  const { t } = useTranslation('reports');
  const filters = useReportsStore((s) => s.filters);
  const setFilter = useReportsStore((s) => s.setFilter);
  const clearFilters = useReportsStore((s) => s.clearFilters);
  const count = activeFilterCount(filters);
  const providers = useProviderViews();
  const { data: agents = [] } = useAgentViews();
  const { data: models = [] } = useModelViews();
  const { data: repos = [] } = useProjects();
  const providerRank = (id: string) => {
    const rank = providers.data?.findIndex((p) => p.id === id) ?? -1;
    return rank < 0 ? Number.MAX_SAFE_INTEGER : rank;
  };

  const groups: {
    key: keyof ReportFilters;
    label: string;
    icon: typeof Bot;
    options: { id: string; label: string; icon?: ReactNode; section?: string }[];
  }[] = [
    {
      key: 'agentId',
      label: t('filters.agent'),
      icon: Bot,
      options: agents.map((a) => ({ id: coreEntityId('agt', a.id), label: a.name })),
    },
    {
      key: 'modelId',
      label: t('filters.model'),
      icon: Cpu,
      options: [...models]
        .sort((a, b) => providerRank(a.providerId) - providerRank(b.providerId))
        .map((m) => ({
          id: coreModelId(m.id),
          label: m.name,
          section: providers.data?.find((p) => p.id === m.providerId)?.name ?? m.providerId,
          icon: <ModelIcon model={m.id} size={14} label={null} color />,
        })),
    },
    {
      key: 'projectId',
      label: t('filters.project'),
      icon: FolderGit2,
      options: repos.map((repo) => ({ id: coreEntityId('rep', repo.id), label: repo.name })),
    },
  ];

  const single = groups
    .flatMap((g) => g.options.filter((o) => o.id === filters[g.key]))
    .map((o) => o.label);
  const label =
    count === 0 ? t('filters.label') : count === 1 ? single[0] : t('filters.count', { count });

  return (
    <Menu
      align="end"
      trigger={
        <Button
          size="sm"
          variant={count > 0 ? 'secondary' : 'ghost'}
          icon={icon(ListFilter)}
          className="max-w-44"
        >
          <span className="sr-only truncate @3xl/reports:not-sr-only">{label}</span>
        </Button>
      }
    >
      {groups.map((group) => (
        <MenuSub key={group.key} label={group.label} icon={icon(group.icon)}>
          <MenuRadioGroup
            value={filters[group.key] ?? ALL}
            onValueChange={(value) =>
              setFilter(group.key, value === ALL ? undefined : (value as ReportFilters['agentId']))
            }
          >
            <MenuRadioItem value={ALL}>{t('filters.all')}</MenuRadioItem>
            {group.options.map((option, index) => (
              <Fragment key={option.id}>
                {option.section && option.section !== group.options[index - 1]?.section ? (
                  <MenuLabel>{option.section}</MenuLabel>
                ) : null}
                <MenuRadioItem value={option.id} icon={option.icon}>
                  {option.label}
                </MenuRadioItem>
              </Fragment>
            ))}
          </MenuRadioGroup>
        </MenuSub>
      ))}
      <MenuSeparator />
      <MenuItem icon={icon(X)} disabled={count === 0} onSelect={clearFilters}>
        {t('filters.clear')}
      </MenuItem>
    </Menu>
  );
}

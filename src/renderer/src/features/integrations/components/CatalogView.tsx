import { useIntegrationViews, useMcpServers } from '@/services/integrations';
import { ComingSoon, Skeleton } from '@/design-system/primitives';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState, PageBody, SearchInput } from '@/design-system/primitives';
import { Reveal } from '@/design-system/motion';
import { catalogSections, isSetUp, type CatalogFilter } from '../lib/filter';
import { useCatalogText } from '../lib/use-catalog-text';
import { useIntegrations } from '../store';
import { CatalogSectionView } from './CatalogSectionView';
import { ConnectedSummary } from './ConnectedSummary';
import { FilterPills } from './FilterPills';
import { NoResults } from './NoResults';

export interface CatalogViewProps {
  filter: CatalogFilter;
  onFilterChange: (filter: CatalogFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
}

const sleepy = {
  seed: 'integrations-none',
  shape: 'cloud',
  hue: 'mint',
  accessory: 'none',
} as const;

/** Title and connected summary, one wide search, category pills, then sections of rows. */
export function CatalogView({ filter, onFilterChange, query, onQueryChange }: CatalogViewProps) {
  const { t } = useTranslation('integrations');
  const text = useCatalogText();
  const served = useIntegrationViews().data ?? [];
  const mcp = useMcpServers();
  const servers = mcp.data;
  const loadingServers = mcp.status === 'loading' || mcp.hasMore;
  const setMcpDialogOpen = useIntegrations((state) => state.setMcpDialogOpen);
  // Search matches the description the user actually reads, in their language.
  const integrations = served.map((item) => ({ ...item, description: text.description(item) }));
  const sections = catalogSections(integrations, servers, filter, query);
  const setUp = integrations.filter(isSetUp);

  const pick = (next: CatalogFilter) => {
    onFilterChange(next);
    onQueryChange('');
  };

  return (
    <PageBody maxWidth="lg" className="@container flex flex-col gap-6 px-8 pt-8 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h2 className="text-2xl font-semibold">{t('hero.title')}</h2>
        <ConnectedSummary
          integrations={setUp}
          selected={filter === 'connected'}
          onOpen={() => pick(filter === 'connected' ? 'all' : 'connected')}
        />
      </div>

      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <SearchInput
            value={query}
            onValueChange={onQueryChange}
            placeholder={t('search')}
            aria-label={t('search')}
            clearLabel={t('common:actions.clear')}
            size="lg"
            containerClassName="flex-1 rounded-full px-4 h-control-xl"
          />
          <Button
            size="lg"
            variant="secondary"
            icon={<Plus strokeWidth={1.75} />}
            className="h-control-xl shrink-0 rounded-full px-4"
            onClick={() => setMcpDialogOpen(true)}
            aria-label={t('addMcp')}
          >
            {/* Icon only when the page is narrow, so the search keeps its room. */}
            <span className="hidden @xl:inline">{t('addMcp')}</span>
          </Button>
        </div>
        <FilterPills value={filter} onValueChange={pick} />
      </div>

      {['error', 'unavailable'].includes(mcp.status) ? (
        <ComingSoon errorKey={mcp.error?.code} onRetry={mcp.refetch} />
      ) : loadingServers ? (
        <Skeleton lines={2} />
      ) : null}
      {sections.length > 0 ? (
        <div className="flex flex-col gap-10 pt-2">
          {sections.map((section, index) => (
            <Reveal key={`${filter}-${section.id}`} index={index}>
              <CatalogSectionView section={section} onViewAll={pick} />
            </Reveal>
          ))}
        </div>
      ) : filter === 'mcp' && (mcp.status !== 'ready' || loadingServers) ? null : query.trim() ? (
        <NoResults query={query} />
      ) : (
        <EmptyState
          icon={<Mascot spec={sleepy} mood="sleeping" size="xl" />}
          title={t(filter === 'connected' ? 'emptyConnected.title' : 'emptyCategory.title')}
          description={t(
            filter === 'connected' ? 'emptyConnected.description' : 'emptyCategory.description',
          )}
          action={
            filter === 'mcp' ? (
              <Button
                variant="primary"
                icon={<Plus strokeWidth={1.75} />}
                onClick={() => setMcpDialogOpen(true)}
              >
                {t('addMcp')}
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => pick('all')}>
                {t('filters.showAll')}
              </Button>
            )
          }
        />
      )}
    </PageBody>
  );
}

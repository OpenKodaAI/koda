import { useIntegrationViews, useMcpServers } from '@/services/integrations';
import { ComingSoon, PageBody, Skeleton } from '@/design-system/primitives';
import { Reveal } from '@/design-system/motion';
import { catalogSections } from '../lib/filter';
import { useCatalogText } from '../lib/use-catalog-text';
import { CatalogSectionView } from './CatalogSectionView';
import { NoResults } from './NoResults';

/** What is connected, then everything that can be: one press on a logo starts it. */
export function CatalogView({ query }: { query: string }) {
  const text = useCatalogText();
  const served = useIntegrationViews().data ?? [];
  const mcp = useMcpServers();
  const loadingServers = mcp.status === 'loading' || mcp.hasMore;
  // Search matches the description the user actually reads, in their language.
  const integrations = served.map((item) => ({ ...item, description: text.description(item) }));
  const sections = catalogSections(integrations, mcp.data, query);

  return (
    <PageBody maxWidth="lg" className="@container flex flex-col gap-10 px-8 pt-8 pb-16">
      {['error', 'unavailable'].includes(mcp.status) ? (
        <ComingSoon errorKey={mcp.error?.code} onRetry={mcp.refetch} />
      ) : loadingServers ? (
        <Skeleton lines={2} />
      ) : null}
      {sections.map((section, index) => (
        <Reveal key={section.id} index={index}>
          <CatalogSectionView section={section} />
        </Reveal>
      ))}
      {sections.length === 0 && query.trim() ? <NoResults query={query} /> : null}
    </PageBody>
  );
}

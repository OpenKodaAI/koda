import { useTranslation } from 'react-i18next';
import type { CatalogFilter, CatalogSection } from '../lib/filter';
import { IntegrationRow } from './IntegrationRow';
import { McpServerRow } from './McpServerRow';

export interface CatalogSectionViewProps {
  section: CatalogSection;
  onViewAll: (filter: CatalogFilter) => void;
}

/** Plain heading, a quiet "View all", and a two-column list of rows. */
export function CatalogSectionView({ section, onViewAll }: CatalogSectionViewProps) {
  const { t } = useTranslation('integrations');
  const headingId = `catalog-${section.id}`;
  const title =
    section.kind === 'category' && section.category
      ? t(`filters.${section.category}`)
      : t(`sections.${section.kind}`);

  const viewAll = section.viewAll;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <header className="flex items-baseline justify-between gap-4">
        <h2 id={headingId} className="text-lg font-medium">
          {title}
        </h2>
        {viewAll ? (
          <button
            type="button"
            onClick={() => onViewAll(viewAll)}
            aria-label={t('viewAllLabel', { section: title, count: section.total })}
            className="rounded-sm text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('viewAll')}
          </button>
        ) : null}
      </header>
      <ul className="grid grid-cols-1 gap-x-10 gap-y-1 @2xl:grid-cols-2">
        {section.items.map((item) => (
          <li
            key={item.kind === 'integration' ? item.integration.id : item.server.id}
            className="min-w-0"
          >
            {item.kind === 'integration' ? (
              <IntegrationRow integration={item.integration} />
            ) : (
              <McpServerRow server={item.server} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

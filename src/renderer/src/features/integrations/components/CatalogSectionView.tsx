import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import type { CatalogSection } from '../lib/filter';
import { IntegrationRow } from './IntegrationRow';
import { McpServerRow } from './McpServerRow';

/** A quiet title over its rows: what is connected one under the other, what can be added in columns. */
export function CatalogSectionView({ section }: { section: CatalogSection }) {
  const { t } = useTranslation('integrations');
  const headingId = `catalog-${section.id}`;
  const wide = section.id === 'connected' || section.id === 'results';
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-sm text-fg-muted">
        {t(`sections.${section.id}`)}
      </h2>
      <ul className={cn('-mx-3 grid', wide ? 'grid-cols-1' : '@lg:grid-cols-2 @4xl:grid-cols-3')}>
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

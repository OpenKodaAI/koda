import { ArrowUpRight, Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { knowledgeSources, type KnowledgeSourceBrand } from '../lib/knowledge';

export interface SourceTilesProps {
  connected: Set<KnowledgeSourceBrand>;
  onConnect: (brand: KnowledgeSourceBrand) => void;
  /** Ends the row with a link to Integrations (not offered mid-creation, where it would lose the form). */
  showMore?: boolean;
}

const row = 'flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-base';
const press =
  'group transition-colors duration-(--duration-fast) hover:bg-hover active:bg-control-press';

/** "Connect a source": the tools by their logos; one press connects, a check says it is connected. */
export function SourceTiles({ connected, onConnect, showMore = false }: SourceTilesProps) {
  const { t } = useTranslation('agents');
  return (
    <ul className="-mx-3 grid grid-cols-2 gap-x-4 sm:grid-cols-3">
      {knowledgeSources.map((brand) => {
        const on = connected.has(brand);
        const logo = (
          <span className="flex size-6 shrink-0 items-center justify-center text-fg">
            <BrandIcon brand={brand} size={20} label={null} color />
          </span>
        );
        return (
          <li key={brand}>
            {on ? (
              <div className={row}>
                {logo}
                <span className="min-w-0 flex-1 truncate">{brandLabel(brand)}</span>
                <Check aria-hidden strokeWidth={2} className="size-4 shrink-0 text-success" />
                <span className="sr-only">{t('knowledge.connect.connected')}</span>
              </div>
            ) : (
              <button type="button" onClick={() => onConnect(brand)} className={`${row} ${press}`}>
                {logo}
                <span className="min-w-0 flex-1 truncate">
                  {brandLabel(brand)}
                  <span className="sr-only"> {t('knowledge.connect.action')}</span>
                </span>
                <Plus
                  aria-hidden
                  strokeWidth={1.75}
                  className="size-4 shrink-0 text-fg-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                />
              </button>
            )}
          </li>
        );
      })}
      {showMore ? (
        <li>
          <Link to="/integrations" className={`${row} ${press} text-fg-muted hover:text-fg`}>
            <span className="min-w-0 flex-1 truncate">{t('knowledge.connect.more')}</span>
            <ArrowUpRight aria-hidden strokeWidth={1.75} className="size-4 shrink-0" />
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

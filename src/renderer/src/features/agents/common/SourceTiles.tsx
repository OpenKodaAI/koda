import { ArrowUpRight, Blocks, Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';
import { knowledgeSources, type KnowledgeSourceBrand } from '../lib/knowledge';

export interface SourceTilesProps {
  connected: Set<KnowledgeSourceBrand>;
  onConnect: (brand: KnowledgeSourceBrand) => void;
  /** Ends the row with a link to Integrations (not offered mid-creation, where it would lose the form). */
  showMore?: boolean;
}

/** The brand's logo in its own colours, with nothing behind it. */
function Logo({ brand }: { brand: KnowledgeSourceBrand }) {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center text-fg">
      <BrandIcon brand={brand} size={20} label={null} color />
    </span>
  );
}

/** "Connect a source": one tile per tool, showing Connect or Connected. */
export function SourceTiles({ connected, onConnect, showMore = false }: SourceTilesProps) {
  const { t } = useTranslation('agents');
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {knowledgeSources.map((brand) => {
        const on = connected.has(brand);
        const body = (
          <>
            <Logo brand={brand} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">
              {brandLabel(brand)}
              {on ? null : <span className="sr-only"> {t('knowledge.connect.action')}</span>}
            </span>
            {on ? (
              <span className="flex shrink-0 items-center text-success">
                <Check aria-hidden strokeWidth={2} className="size-4" />
                <span className="sr-only">{t('knowledge.connect.connected')}</span>
              </span>
            ) : (
              <Plus
                aria-hidden
                strokeWidth={1.75}
                className="size-4 shrink-0 text-fg-muted transition-colors duration-(--duration-fast) group-hover:text-fg"
              />
            )}
          </>
        );
        return (
          <li key={brand}>
            {on ? (
              <div className="flex h-12 items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5">
                {body}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onConnect(brand)}
                className={cn(
                  'group flex h-12 w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5 text-left outline-none',
                  'transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-hover',
                  'focus-visible:outline-2 focus-visible:outline-ring',
                )}
              >
                {body}
              </button>
            )}
          </li>
        );
      })}
      {showMore ? (
        <li>
          <Link
            to="/integrations"
            className={cn(
              'flex h-12 items-center gap-2.5 rounded-lg border border-dashed border-line px-2.5 outline-none',
              'transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-hover',
              'focus-visible:outline-2 focus-visible:outline-ring',
            )}
          >
            <span className="flex size-6 shrink-0 items-center justify-center text-fg-muted">
              <Blocks aria-hidden strokeWidth={1.75} className="size-4.5" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">
              {t('knowledge.connect.more')}
            </span>
            <ArrowUpRight aria-hidden strokeWidth={1.75} className="size-4 text-fg-muted" />
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

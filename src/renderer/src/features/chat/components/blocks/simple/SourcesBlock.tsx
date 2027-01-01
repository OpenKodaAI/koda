import { ChevronDown } from 'lucide-react';
import { Collapse } from '@/design-system/motion';
import { KnowledgeCitation } from '@/features/agents';
import { isId } from '@/services';
import { cn } from '@/shared/lib/cn';
import { LinkFavicon } from '../links/LinkFavicon';
import type { BlockOf } from '../types';
import { useActivityDetail, useFold } from '../use-activity';
import { useBlocksT } from '../use-blocks-t';

/** Favicons drawn in the folded stack. */
const STACK = 4;

export interface SourcesBlockProps {
  block: BlockOf<'sources'>;
}

/**
 * Where an answer came from, folded to one quiet line: a small stack of site marks and "4 sources".
 * Open, it lists each source numbered, with its title and site.
 */
export function SourcesBlock({ block }: SourcesBlockProps) {
  const { t } = useBlocksT();
  const [open, toggle] = useFold(useActivityDetail() === 'verbose');
  const count = block.sources.length;

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="group -ml-1 flex h-7 w-fit items-center gap-2 rounded-md px-1 text-xs text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg-secondary"
      >
        <span aria-hidden className="flex items-center">
          {block.sources.slice(0, STACK).map((source, index) => (
            <span
              key={source.url + ':' + index}
              className={cn(
                'flex size-5 items-center justify-center rounded-full bg-raised ring-2 ring-canvas',
                index > 0 && '-ml-1.5',
              )}
            >
              <LinkFavicon link={{ brand: source.brand, site: source.site }} size={12} />
            </span>
          ))}
        </span>
        <span className="font-medium">{t('sources.count', { count })}</span>
        <ChevronDown
          strokeWidth={1.75}
          aria-hidden
          className={cn(
            'size-3.5 text-fg-faint transition-transform duration-(--duration-base) group-hover:text-fg-muted',
            open && 'rotate-180',
          )}
        />
      </button>
      <Collapse open={open}>
        <ol className="mt-1 flex max-w-xl flex-col">
          {block.sources.map((source, index) => (
            <SourceRow key={source.url + ':' + index} source={source} index={index} />
          ))}
        </ol>
      </Collapse>
    </div>
  );
}

type Source = BlockOf<'sources'>['sources'][number] & { ref?: string };

function destination(raw: string) {
  const local = /^koda:\/\/knowledge\/([^/?#]+)\?doc=([1-9]\d*)&chunk=(0|[1-9]\d*)$/.exec(raw);
  if (
    local &&
    isId('kno', local[1]) &&
    Number.isSafeInteger(Number(local[2])) &&
    Number.isSafeInteger(Number(local[3]))
  ) {
    return { itemId: local[1], chunk: Number(local[3]) };
  }
  if (!/^https?:\/\//i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!url.username && !url.password && url.hostname) return { href: url.href };
}

function SourceRow({ source, index }: { source: Source; index: number }) {
  const { t } = useBlocksT();
  const target = destination(source.url);
  const marker = source.ref && /^k[0-9]+$/.test(source.ref) ? '[' + source.ref + ']' : index + 1;
  return (
    <li className="flex min-h-8 min-w-0 items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-hover">
      <span className="shrink-0 text-xs text-fg-muted tabular">{marker}</span>
      <LinkFavicon link={{ site: source.site, brand: source.brand }} size={14} />
      {target?.itemId ? (
        <KnowledgeCitation itemId={target.itemId} chunk={target.chunk} label={source.title} />
      ) : target?.href ? (
        <a
          className="min-w-0 flex-1 truncate rounded-sm text-fg focus-visible:ring-2 focus-visible:ring-line-strong"
          href={target.href}
          target="_blank"
          rel="noreferrer"
        >
          {source.title}
        </a>
      ) : (
        <>
          <span className="min-w-0 truncate text-fg-muted">{source.title}</span>
          <span className="shrink-0 text-xs text-fg-muted">{t('sources.unavailable')}</span>
        </>
      )}
      <span className="ml-auto shrink-0 text-xs text-fg-muted">{source.site}</span>
    </li>
  );
}

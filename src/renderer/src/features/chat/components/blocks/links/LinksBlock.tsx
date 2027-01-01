import { ChevronDown, Link2 } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/shared/lib/cn';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { LinkRow } from './LinkRow';

/** Rows shown before "Show N more". */
export const LINKS_VISIBLE = 3;

export interface LinksBlockProps {
  messageId?: string;
  block: BlockOf<'links'>;
}

/** Several links as one tidy stack of rows: favicon, title, meta, thumbnail. */
export function LinksBlock({ block, messageId }: LinksBlockProps) {
  const { t } = useBlocksT();
  const [all, setAll] = useState(false);
  const hidden = block.links.length - LINKS_VISIBLE;
  const shown = all || hidden <= 1 ? block.links : block.links.slice(0, LINKS_VISIBLE);

  return (
    <BlockCard narrow>
      <BlockCardHeader
        icon={<Link2 />}
        title={t('links.title')}
        meta={t('links.count', { count: block.links.length })}
      />
      <ul className="flex flex-col p-1.5 pt-1">
        {shown.map((link, index) => (
          <LinkRow key={`${String(index)}:${link.url}`} link={link} messageId={messageId} />
        ))}
      </ul>
      {hidden > 1 ? (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((value) => !value)}
          className="mx-1.5 mb-1.5 flex h-8 w-[calc(100%-0.75rem)] items-center justify-center gap-1 rounded-md text-xs font-medium text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          {all ? t('links.showLess') : t('links.showMore', { count: hidden })}
          <ChevronDown
            strokeWidth={1.75}
            aria-hidden
            className={cn(
              'size-3.5 transition-transform duration-(--duration-base)',
              all && 'rotate-180',
            )}
          />
        </button>
      ) : null}
    </BlockCard>
  );
}

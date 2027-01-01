import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IconButton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { CardTile } from './CardTile';

export interface CardsBlockProps {
  block: BlockOf<'cards'>;
}

/** A set of cards: a wrapping grid, or a carousel that scrolls sideways with snap. */
export function CardsBlock({ block }: CardsBlockProps) {
  const { t } = useBlocksT();
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const carousel = block.layout === 'carousel';
  const columns = block.cards.length % 3 === 0 || block.cards.length > 4 ? 3 : 2;
  // Which ends of the strip are reached; both true when everything fits (no arrows then).
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const element = track.current;
    if (!element) return;
    const max = element.scrollWidth - element.clientWidth;
    setEdges({ start: element.scrollLeft <= 1, end: element.scrollLeft >= max - 1 });
  }, []);

  useEffect(() => {
    const element = track.current;
    if (!carousel || !element) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [carousel, measure, block.cards.length]);

  const scroll = (direction: 1 | -1) => {
    const element = track.current;
    if (!element) return;
    element.scrollBy({
      left: direction * element.clientWidth * 0.8,
      behavior: reduced ? 'auto' : 'smooth',
    });
  };

  return (
    // A carousel's scroller is the labelled region; naming the wrapper too would nest two regions
    // with the same name.
    <section
      aria-label={carousel ? undefined : block.title}
      className="flex min-w-0 flex-col gap-2"
    >
      {block.title || carousel ? (
        <div className="flex min-h-7 items-center gap-2">
          {block.title ? (
            <h4 className="min-w-0 truncate text-sm font-medium text-fg">{block.title}</h4>
          ) : null}
          <span className="text-xs text-fg-muted tabular">
            {t('cards.count', { count: block.cards.length })}
          </span>
          {carousel && !(edges.start && edges.end) ? (
            <span className="ml-auto flex items-center gap-0.5">
              <IconButton
                size="xs"
                variant="ghost"
                label={t('cards.previous')}
                disabled={edges.start}
                onClick={() => scroll(-1)}
              >
                <ChevronLeft strokeWidth={1.75} />
              </IconButton>
              <IconButton
                size="xs"
                variant="ghost"
                label={t('cards.next')}
                disabled={edges.end}
                onClick={() => scroll(1)}
              >
                <ChevronRight strokeWidth={1.75} />
              </IconButton>
            </span>
          ) : null}
        </div>
      ) : null}
      {carousel ? (
        // Keyboard users scroll the strip itself, so the scroller must take focus.
        <div
          ref={track}
          role="region"
          aria-label={block.title ?? t('cards.label')}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          onScroll={measure}
          className="-mx-1 snap-x snap-mandatory scroll-px-1 [scrollbar-width:none] overflow-x-auto rounded-md px-1 pb-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ul className="flex gap-3">
            {block.cards.map((card) => (
              <li key={card.id} className="flex w-56 shrink-0 snap-start">
                <CardTile card={card} />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ul className={cn('grid gap-3', columns === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
          {block.cards.map((card) => (
            <li key={card.id} className="flex">
              <CardTile card={card} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

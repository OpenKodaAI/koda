import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react';
import { Sparkline } from '@/design-system/charts';
import type { StatItem } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';

const arrows = { up: ArrowUpRight, down: ArrowDownRight, flat: ArrowRight } as const;

/** Whether a delta reads as good news: by default up is good, down is bad, flat is neutral. */
export function deltaTone(delta: NonNullable<StatItem['delta']>): 'success' | 'danger' | 'neutral' {
  if (delta.direction === 'flat') return 'neutral';
  const good = delta.good ?? delta.direction === 'up';
  return good ? 'success' : 'danger';
}

export interface StatsBlockProps {
  block: BlockOf<'stats'>;
}

/** A KPI row: label, big value, delta and a filled sparkline per stat, split by hairlines. */
export function StatsBlock({ block }: StatsBlockProps) {
  const { t } = useBlocksT();
  return (
    <BlockCard>
      {block.title ? <BlockCardHeader title={block.title} /> : null}
      <dl
        // As many columns as fit; the left border of the first one falls outside the card.
        className="-ml-px grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-y-4 py-3"
      >
        {block.items.map((item) => {
          const tone = item.delta ? deltaTone(item.delta) : 'neutral';
          const Arrow = item.delta ? arrows[item.delta.direction] : undefined;
          return (
            <div key={item.label} className="flex min-w-0 flex-col gap-1 border-l border-line px-4">
              <dt className="truncate text-xs text-fg-muted">{item.label}</dt>
              <dd className="flex min-w-0 flex-col gap-1">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-xl font-semibold wrap-anywhere text-fg tabular">
                    {item.value}
                  </span>
                  {item.delta && Arrow ? (
                    <span
                      className={cn(
                        'flex shrink-0 items-center gap-0.5 text-xs font-medium tabular',
                        tone === 'success' && 'text-success',
                        tone === 'danger' && 'text-danger',
                        tone === 'neutral' && 'text-fg-muted',
                      )}
                    >
                      <Arrow strokeWidth={2} className="size-3" aria-hidden />
                      <span className="sr-only">{t(`stats.${item.delta.direction}`)}</span>
                      {item.delta.value}
                    </span>
                  ) : null}
                </span>
                {item.trend?.length ? (
                  <Sparkline
                    values={item.trend}
                    width={128}
                    height={28}
                    color="currentColor"
                    className={cn(
                      'mt-1 max-w-full',
                      tone === 'success' && 'text-success',
                      tone === 'danger' && 'text-danger',
                      tone === 'neutral' && 'text-fg-muted',
                    )}
                  />
                ) : null}
                {item.hint ? (
                  <span className="truncate text-xs text-fg-muted">{item.hint}</span>
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
    </BlockCard>
  );
}

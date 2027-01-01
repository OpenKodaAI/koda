import { Circle, CircleCheck, ListChecks } from 'lucide-react';
import { Shimmer } from '@/design-system/motion';
import { StatusGlyph } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';

export interface PlanBlockProps {
  block: BlockOf<'plan'>;
}

/** Checklist of steps: pending (hollow), active (a turning ring + shimmer), done (check). */
export function PlanBlock({ block }: PlanBlockProps) {
  const { t } = useBlocksT();
  const done = block.steps.filter((step) => step.status === 'done').length;
  const total = block.steps.length;

  return (
    <BlockCard narrow>
      <BlockCardHeader
        icon={<ListChecks strokeWidth={1.75} />}
        title={block.title}
        meta={t('plan.progress', { done, total })}
        actions={
          <span
            className="mr-2.5 h-1 w-16 overflow-hidden rounded-full bg-hover"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
            aria-label={t('plan.progress', { done, total })}
          >
            <span
              className="block h-full rounded-full bg-success-mark transition-[width] duration-(--duration-slow) ease-out"
              style={{ width: `${total ? (done / total) * 100 : 0}%` }}
            />
          </span>
        }
      />
      <ol className="flex flex-col px-1 pt-1 pb-2">
        {block.steps.map((step, index) => (
          <li key={index} className="flex min-h-8 items-center gap-2.5 px-3 text-sm">
            <span className="flex size-4 shrink-0 items-center justify-center">
              {step.status === 'done' ? (
                <CircleCheck strokeWidth={1.75} className="size-4 text-success" aria-hidden />
              ) : step.status === 'active' ? (
                <StatusGlyph status="working" className="size-4 text-fg-secondary" />
              ) : (
                <Circle strokeWidth={1.75} className="size-4 text-fg-faint" aria-hidden />
              )}
            </span>
            <span className="sr-only">{t(`plan.status.${step.status}`)}</span>
            <span
              className={cn(
                'min-w-0',
                step.status === 'done' && 'text-fg-muted',
                step.status === 'pending' && 'text-fg-secondary',
              )}
            >
              {step.status === 'active' ? (
                <Shimmer className="font-medium">{step.label}</Shimmer>
              ) : (
                step.label
              )}
            </span>
          </li>
        ))}
      </ol>
    </BlockCard>
  );
}

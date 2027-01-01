import { ArrowUpRight } from 'lucide-react';
import { useDates } from '@/shared/preferences';
import { Link } from 'react-router';
import { ModelIcon } from '@/design-system/brands';
import { legacyEntityId } from '@/services/legacy/fixture-ids';
import { cn } from '@/shared/lib/cn';
import { BlockCard } from '../BlockCard';
import { BrandMark, isProviderBrand } from '../shared/BrandMark';
import { Markdown } from '../text/Markdown';
import type { BlockContext, BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { WorkerMenu } from './WorkerMenu';
import { WorkerState } from './WorkerState';

export interface WorkerBlockProps {
  block: BlockOf<'worker'>;
  /** Absent outside a conversation, such as in the gallery: the card has no menu there. */
  context?: BlockContext;
}

/**
 * A sub-agent card: the model's logo on a tile, the worker's name (opens its session), its state
 * and time, and its latest summary. Started workers shimmer "Working"; finished and failed ones
 * get one coloured mark.
 */
export function WorkerBlock({ block, context }: WorkerBlockProps) {
  const { t } = useBlocksT();
  const dates = useDates();
  // The worker's own record; an older card has only the conversation of its agent.
  const target = block.workerConversationId ?? block.conversationId;
  const failed = block.event === 'failed';
  const time = dates.time(block.at);
  const name = <span className="truncate text-sm font-medium text-fg">{block.name}</span>;

  return (
    <BlockCard narrow tone={failed ? 'danger' : 'neutral'} className="flex gap-3 p-3 pr-3.5">
      <span className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-inset text-fg-secondary">
        {block.model ? (
          <ModelIcon model={block.model} size={16} label={null} color />
        ) : isProviderBrand(block.providerId) ? (
          <BrandMark brand={block.providerId} size={16} />
        ) : null}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-h-8 min-w-0 items-center gap-2">
          <span className="sr-only">{t(`worker.kind.${block.event}`)}</span>
          {target ? (
            <Link
              to={`/chat/${legacyEntityId(target)}`}
              aria-label={t('worker.open', { name: block.name })}
              className="group flex min-w-0 items-center gap-1 rounded-xs hover:underline"
            >
              {name}
              <ArrowUpRight
                strokeWidth={1.75}
                aria-hidden
                className="size-3.5 shrink-0 text-fg-muted group-hover:text-fg"
              />
            </Link>
          ) : (
            name
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
            <WorkerState event={block.event} />
            <time dateTime={block.at} className="text-fg-muted max-md:hidden">
              {time}
            </time>
            {block.workerId && context?.answers ? (
              <WorkerMenu
                block={block}
                workerId={block.workerId}
                conversationId={context.conversationId}
              />
            ) : null}
          </span>
        </div>
        {block.summary ? (
          <div className={cn('text-fg-secondary', failed && 'text-fg')}>
            <Markdown compact>{block.summary}</Markdown>
          </div>
        ) : null}
      </div>
    </BlockCard>
  );
}

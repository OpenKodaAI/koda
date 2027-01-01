import { CircleCheck, CircleStop, CircleX, MessageSquareText } from 'lucide-react';
import { Shimmer } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';

/** A worker's state: a shimmer while it runs, one quiet mark once it updates, finishes or fails. */
export function WorkerState({ event }: { event: BlockOf<'worker'>['event'] }) {
  const { t } = useBlocksT();
  const label = t(`worker.state.${event}`);
  if (event === 'started') return <Shimmer className="text-fg-secondary">{label}</Shimmer>;
  if (event === 'update') {
    return (
      <>
        <MessageSquareText strokeWidth={1.75} className="size-3.5 text-fg-muted" aria-hidden />
        <span className="text-fg-secondary">{label}</span>
      </>
    );
  }
  if (event === 'stopped' || event === 'cancelled') {
    return (
      <>
        <CircleStop strokeWidth={1.75} className="size-3.5 text-fg-muted" aria-hidden />
        <span className="text-fg-secondary">{label}</span>
      </>
    );
  }
  const Icon = event === 'finished' ? CircleCheck : CircleX;
  return (
    <>
      <Icon
        strokeWidth={1.75}
        aria-hidden
        className={cn('size-3.5', event === 'finished' ? 'text-success' : 'text-danger')}
      />
      <span className="text-fg-secondary">{label}</span>
    </>
  );
}

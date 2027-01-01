import { Check } from 'lucide-react';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';

export interface TaskCheckProps {
  checked: boolean;
}

/** Read-only GFM task-list box. Announced as "Done" / "To do" before the item text. */
export function TaskCheck({ checked }: TaskCheckProps) {
  const { t } = useBlocksT();
  return (
    <span
      role="img"
      aria-label={t(checked ? 'markdown.taskDone' : 'markdown.taskOpen')}
      className={cn(
        'absolute top-[0.3rem] left-0.5 flex size-3.5 items-center justify-center rounded-xs border',
        checked ? 'border-success bg-success-mark text-canvas' : 'border-line-strong',
      )}
    >
      {checked ? <Check strokeWidth={3} className="size-2.5" aria-hidden /> : null}
    </span>
  );
}

import type { TaskPriority } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { priorityBars } from './task-meta';

/** Three rising bars; urgent is a red square with "!". */
export function PriorityGlyph({ priority }: { priority: TaskPriority }) {
  if (priority === 'urgent') {
    return (
      <span
        aria-hidden
        className="flex size-3.5 items-center justify-center rounded-xs bg-danger-mark text-[0.5625rem] leading-none font-bold text-canvas"
      >
        !
      </span>
    );
  }
  const filled = priorityBars[priority];
  return (
    <span aria-hidden className="flex h-3.5 items-end gap-px">
      {[0, 1, 2].map((bar) => (
        <span
          key={bar}
          className={cn(
            'w-0.75 rounded-[1px]',
            bar < filled ? 'bg-fg-secondary' : 'bg-fg-faint/40',
          )}
          style={{ height: `${(bar + 2) * 25}%` }}
        />
      ))}
    </span>
  );
}

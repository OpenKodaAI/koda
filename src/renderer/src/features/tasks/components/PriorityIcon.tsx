import type { TaskPriority } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface PriorityIconProps {
  priority: TaskPriority;
  size?: number;
  /** Translated priority name; decorative when omitted. */
  label?: string;
  className?: string;
}

const bars: Record<Exclude<TaskPriority, 'urgent' | 'none'>, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

/** Signal-strength bars for priority; urgent is a filled warning square. */
export function PriorityIcon({ priority, size = 14, label, className }: PriorityIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('shrink-0', className)}
    >
      {priority === 'urgent' ? (
        <>
          <rect x="1.5" y="1.5" width="13" height="13" rx="3" className="fill-danger-mark" />
          <path d="M8 4.5v4.5" strokeWidth="1.8" strokeLinecap="round" className="stroke-canvas" />
          <circle cx="8" cy="11.4" r="1" className="fill-canvas" />
        </>
      ) : priority === 'none' ? (
        <path
          d="M3.5 8h2M7 8h2M10.5 8h2"
          strokeWidth="1.5"
          strokeLinecap="round"
          className="stroke-fg-faint"
        />
      ) : (
        [0, 1, 2].map((i) => (
          <rect
            key={i}
            x={2.5 + i * 4}
            y={10 - i * 3}
            width="3"
            height={4 + i * 3}
            rx="1"
            className={i < bars[priority] ? 'fill-fg-secondary' : 'fill-fg-faint opacity-40'}
          />
        ))
      )}
    </svg>
  );
}

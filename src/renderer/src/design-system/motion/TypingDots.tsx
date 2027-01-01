import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import './loops.css';

export interface TypingDotsProps {
  /** Accessible text, e.g. "Nova is typing". Decorative when omitted. */
  label?: string;
  className?: string;
}

/** Three bouncing dots in currentColor, for "is typing" states. */
export function TypingDots({ label, className }: TypingDotsProps) {
  const reduced = useReducedMotion();
  return (
    <span
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('inline-flex items-center gap-[3px]', className)}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={cn(
            'size-[5px] rounded-full bg-current',
            reduced ? 'opacity-60' : 'kmo-bounce',
          )}
          style={reduced ? undefined : { animationDelay: `${i * 140}ms` }}
        />
      ))}
    </span>
  );
}

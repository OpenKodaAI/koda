import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface CaretProps {
  className?: string;
}

/** Blinking block caret shown at the end of streaming text. */
export function Caret({ className }: CaretProps) {
  const reduced = useReducedMotion();
  return (
    <span
      aria-hidden
      className={cn(
        'ml-0.5 inline-block h-[1.05em] w-[0.5em] translate-y-[0.15em] rounded-[2px] bg-current opacity-70',
        !reduced && 'animate-caret',
        className,
      )}
    />
  );
}

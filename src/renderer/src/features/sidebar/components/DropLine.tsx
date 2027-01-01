import { cn } from '@/shared/lib/cn';

export interface DropLineProps {
  edge: 'top' | 'bottom';
  className?: string;
}

/** 2px insertion marker showing where a dragged row or section will land. */
export function DropLine({ edge, className }: DropLineProps) {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-info',
        'before:absolute before:top-1/2 before:-left-1 before:size-1.5 before:-translate-y-1/2 before:rounded-full before:border-[1.5px] before:border-info before:bg-frame',
        edge === 'top' ? '-top-px' : '-bottom-px',
        className,
      )}
    />
  );
}

import { cn } from '@/shared/lib/cn';

export interface TickProps {
  /** Pixel size of the square. */
  size?: number;
  /** Accessible text, e.g. "Done". Decorative when omitted. */
  label?: string;
  className?: string;
}

/** A tick that draws itself when it appears: something is done. In `currentColor`. */
export function Tick({ size = 14, label, className }: TickProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('shrink-0', className)}
    >
      <path
        d="M2.3 7.6 5.6 10.8 12 3.6"
        pathLength={1}
        strokeDasharray={1}
        className="animate-draw"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

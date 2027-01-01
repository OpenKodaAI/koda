import type { SVGProps } from 'react';
import { cn } from '@/shared/lib/cn';

export interface SpinnerProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  /** Pixel size of the square. */
  size?: number;
  /** Accessible label; when omitted the spinner is decorative. */
  label?: string;
}

/** Thin rotating ring in `currentColor`. */
export function Spinner({ size = 14, label, className, ...props }: SpinnerProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('shrink-0 animate-spin', className)}
      {...props}
    >
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.5" />
      <path
        d="M14.25 8A6.25 6.25 0 0 0 8 1.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

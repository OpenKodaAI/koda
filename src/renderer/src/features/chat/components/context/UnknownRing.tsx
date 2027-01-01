import { cn } from '@/shared/lib/cn';

/** The context ring when nobody reported a share: a dashed track, never an empty or a full one. */
export function UnknownRing({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={cn('shrink-0', className)}
    >
      <circle
        cx="8"
        cy="8"
        r="6.75"
        fill="none"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeDasharray="2.3 3"
        className="stroke-current"
      />
    </svg>
  );
}

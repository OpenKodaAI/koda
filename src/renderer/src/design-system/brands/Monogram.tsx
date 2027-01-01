import { cn } from '@/shared/lib/cn';

export interface MonogramProps {
  /** Name to abbreviate: its first letter is drawn. */
  text: string;
  /** Pixels. Default 16. */
  size?: number;
  /** Accessible name. Omit for decorative use. */
  label?: string;
  className?: string;
}

/** Neutral fallback for a brand with no packaged logo: first letter in a rounded square. */
export function Monogram({ text, size = 16, label, className }: MonogramProps) {
  const letter = (text.trim()[0] ?? '?').toUpperCase();
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      className={cn('shrink-0', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <rect
        x="2.75"
        y="2.75"
        width="18.5"
        height="18.5"
        rx="5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <text
        x="12"
        y="12"
        dy="0.36em"
        textAnchor="middle"
        fontSize="11.5"
        fontWeight="600"
        fontFamily="var(--font-sans)"
        fill="currentColor"
      >
        {letter}
      </text>
    </svg>
  );
}

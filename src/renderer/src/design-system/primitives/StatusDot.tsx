import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ai';

const tones: Record<StatusTone, string> = {
  neutral: 'bg-fg-faint',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  ai: 'bg-ai',
};

export interface StatusDotProps {
  tone?: StatusTone;
  /** 6 or 8 px. */
  size?: 6 | 8;
  /** Soft expanding halo for live states. */
  pulse?: boolean;
  /** Accessible label; decorative when omitted. */
  label?: string;
  className?: string;
}

/** Tiny colored dot for presence and health. */
export function StatusDot({
  tone = 'neutral',
  size = 6,
  pulse = false,
  label,
  className,
}: StatusDotProps) {
  const reduced = useReducedMotion();
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'relative inline-flex shrink-0 rounded-full',
        size === 6 ? 'size-1.5' : 'size-2',
        tones[tone],
        className,
      )}
    >
      {pulse && !reduced ? (
        <span
          className={cn(
            'absolute inset-0 animate-ping rounded-full opacity-60 [animation-duration:1.6s]',
            tones[tone],
          )}
        />
      ) : null}
    </span>
  );
}

import { cn } from '@/shared/lib/cn';

export type MeterTone = 'neutral' | 'warning' | 'danger';

/** Tone for a usage ratio: neutral below `warnAt`, warning below `criticalAt`, then danger. */
export function meterTone(value: number, warnAt = 0.8, criticalAt = 0.95): MeterTone {
  if (value >= criticalAt) return 'danger';
  if (value >= warnAt) return 'warning';
  return 'neutral';
}

export const meterFill: Record<MeterTone, string> = {
  neutral: 'bg-fg-muted',
  warning: 'bg-warning-mark',
  danger: 'bg-danger-mark',
};

export interface MeterProps {
  /** Ratio 0..1 (clamped). */
  value: number;
  warnAt?: number;
  criticalAt?: number;
  size?: 'sm' | 'md';
  /** Accessible name. Without one the bar is decorative (aria-hidden): the surrounding text must state the value. */
  'aria-label'?: string;
  /** Spoken value, e.g. "82k of 200k tokens". */
  valueText?: string;
  className?: string;
}

/** Thin usage bar (quota, context window) that warns as it fills. */
export function Meter({
  value,
  warnAt = 0.8,
  criticalAt = 0.95,
  size = 'sm',
  'aria-label': ariaLabel,
  valueText,
  className,
}: MeterProps) {
  const ratio = Math.min(1, Math.max(0, value));
  const tone = meterTone(ratio, warnAt, criticalAt);

  return (
    <div
      {...(ariaLabel
        ? {
            role: 'meter',
            'aria-label': ariaLabel,
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': Math.round(ratio * 100),
            'aria-valuetext': valueText,
          }
        : { 'aria-hidden': true })}
      data-tone={tone}
      className={cn(
        'w-full overflow-hidden rounded-full bg-active',
        size === 'sm' ? 'h-1' : 'h-1.5',
        className,
      )}
    >
      <div
        className={cn(
          'h-full rounded-full transition-[width,background-color] duration-(--duration-slow) ease-out',
          meterFill[tone],
        )}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}

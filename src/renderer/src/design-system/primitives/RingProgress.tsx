import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { meterTone } from './Meter';

const strokes = {
  neutral: 'stroke-fg-secondary',
  warning: 'stroke-warning-mark',
  danger: 'stroke-danger-mark',
} as const;

export interface RingProgressProps {
  /** Ratio 0..1 (clamped). */
  value: number;
  /** Pixel size of the square. */
  size?: number;
  strokeWidth?: number;
  warnAt?: number;
  criticalAt?: number;
  /** Accessible name. Without one the bar is decorative (aria-hidden): the surrounding text must state the value. */
  'aria-label'?: string;
  valueText?: string;
  /** Rendered in the middle (only legible from ~32px). */
  children?: ReactNode;
  className?: string;
}

/** Small circular usage ring, e.g. context-window fill. Tone follows `Meter` thresholds. */
export function RingProgress({
  value,
  size = 16,
  strokeWidth = 2,
  warnAt = 0.8,
  criticalAt = 0.95,
  'aria-label': ariaLabel,
  valueText,
  children,
  className,
}: RingProgressProps) {
  const ratio = Math.min(1, Math.max(0, value));
  const tone = meterTone(ratio, warnAt, criticalAt);
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  return (
    <span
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
      className={cn('relative inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-fg-faint/45"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - ratio)}
          className={cn(
            'transition-[stroke-dashoffset,stroke] duration-(--duration-slow) ease-out',
            strokes[tone],
            ratio === 0 && 'opacity-0',
          )}
        />
      </svg>
      {children ? (
        <span className="absolute inset-0 flex items-center justify-center text-2xs tabular">
          {children}
        </span>
      ) : null}
    </span>
  );
}

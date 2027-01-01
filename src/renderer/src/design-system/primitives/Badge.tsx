import { cva } from 'class-variance-authority';
import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ai';

/**
 * - `quiet` (default): plain text, no box. With `dot` the text stays neutral and only the dot
 *   carries the tone; without it the text takes the tone colour.
 * - `soft`: tinted chip, for labels that must read as discrete tokens (e.g. file status in a diff).
 * - `solid`: filled, white text. Reserve for the one state per view that needs action.
 */
export type BadgeVariant = 'quiet' | 'soft' | 'solid';

const toneText: Record<BadgeTone, string> = {
  neutral: 'text-fg-muted',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  info: 'text-info',
  ai: 'text-ai',
};

const toneDot: Record<BadgeTone, string> = {
  neutral: 'bg-fg-faint',
  success: 'bg-success-mark',
  warning: 'bg-warning-mark',
  danger: 'bg-danger-mark',
  info: 'bg-info',
  ai: 'bg-ai',
};

const toneIcon: Record<BadgeTone, string> = {
  neutral: '',
  success: '[&_svg]:text-success',
  warning: '[&_svg]:text-warning',
  danger: '[&_svg]:text-danger',
  info: '[&_svg]:text-info',
  ai: '[&_svg]:text-ai',
};

const badgeVariants = cva(
  'inline-flex shrink-0 items-center font-medium whitespace-nowrap tabular [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        quiet: 'gap-1.5 font-normal',
        soft: 'gap-1 rounded-full px-2',
        solid: 'gap-1 rounded-full px-2 text-on-solid',
      },
      tone: {
        neutral: '',
        success: '',
        warning: '',
        danger: '',
        info: '',
        ai: '',
      },
      size: {
        sm: 'text-2xs',
        md: 'text-xs',
      },
    },
    compoundVariants: [
      { variant: ['soft', 'solid'], size: 'sm', className: 'h-4.5' },
      { variant: ['soft', 'solid'], size: 'md', className: 'h-5' },
      { variant: 'soft', tone: 'neutral', className: 'bg-control text-fg-secondary' },
      { variant: 'soft', tone: 'success', className: 'bg-success-soft text-success' },
      { variant: 'soft', tone: 'warning', className: 'bg-warning-soft text-warning' },
      { variant: 'soft', tone: 'danger', className: 'bg-danger-soft text-danger' },
      { variant: 'soft', tone: 'info', className: 'bg-info-soft text-info' },
      { variant: 'soft', tone: 'ai', className: 'bg-ai-soft text-ai' },
      { variant: 'solid', tone: 'neutral', className: 'bg-accent text-accent-fg' },
      { variant: 'solid', tone: 'success', className: 'bg-success-solid' },
      { variant: 'solid', tone: 'warning', className: 'bg-warning-solid' },
      { variant: 'solid', tone: 'danger', className: 'bg-danger-solid' },
      { variant: 'solid', tone: 'info', className: 'bg-info-solid' },
      { variant: 'solid', tone: 'ai', className: 'bg-ai-solid' },
    ],
    defaultVariants: { variant: 'quiet', tone: 'neutral', size: 'md' },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  /** `quiet` (default) · `soft` · `solid`. See the density rules in docs/design-system.md. */
  variant?: BadgeVariant;
  size?: 'sm' | 'md';
  /** Leading status dot in the tone color. */
  dot?: boolean;
  ref?: Ref<HTMLSpanElement>;
}

/** Status or count label. Quiet text by default; boxes only when the state needs attention. */
export function Badge({
  tone = 'neutral',
  variant = 'quiet',
  size,
  dot = false,
  className,
  children,
  ...props
}: BadgeProps) {
  const quiet = variant === 'quiet';
  return (
    <span
      className={cn(
        badgeVariants({ variant, tone, size }),
        // Quiet: a dot carries the tone and the words stay readable; with no dot, the words do.
        quiet && (dot ? 'text-fg-secondary' : toneText[tone]),
        quiet && dot && toneIcon[tone],
        className,
      )}
      {...props}
    >
      {dot ? (
        <span
          aria-hidden
          className={cn('size-1.5 shrink-0 rounded-full', quiet ? toneDot[tone] : 'bg-current')}
        />
      ) : null}
      {children}
    </span>
  );
}

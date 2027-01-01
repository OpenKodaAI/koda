import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * The type hierarchy as class recipes. Most rows need only three levels: `title`, `secondary`,
 * `meta`. Use the strings directly when a component already owns its element.
 */
export const textStyles = {
  /** Page and dialog titles. */
  heading: 'text-lg font-medium text-fg',
  /** Card, section and list-item titles. */
  title: 'text-base font-medium text-fg',
  /** Row titles in dense lists and tables. */
  label: 'text-sm font-medium text-fg',
  /** Default body copy. */
  body: 'text-sm text-fg',
  /** Supporting sentence under a title. */
  secondary: 'text-sm text-fg-secondary',
  /** Counts, times, ids and other small facts. */
  meta: 'text-xs text-fg-muted',
  /** Small headings above groups (not uppercase). */
  overline: 'text-2xs font-medium text-fg-muted',
  /** Big numbers in stats and reports. */
  display: 'text-2xl font-semibold text-fg tabular',
} as const;

export type TextVariant = keyof typeof textStyles;

export interface TextProps extends HTMLAttributes<HTMLElement> {
  variant?: TextVariant;
  /** Element to render; defaults to `p` (`span` for meta and overline). */
  as?: 'p' | 'span' | 'div' | 'h2' | 'h3' | 'h4' | 'dt' | 'dd' | 'label';
  /** Cut to one line with an ellipsis. */
  truncate?: boolean;
  ref?: Ref<HTMLElement>;
}

/** Text in one of the hierarchy levels of `textStyles`. */
export function Text({ variant = 'body', as, truncate, className, ...props }: TextProps) {
  const Component = as ?? (variant === 'meta' || variant === 'overline' ? 'span' : 'p');
  return (
    <Component
      className={cn(textStyles[variant], truncate && 'truncate', className)}
      {...(props as HTMLAttributes<HTMLElement>)}
    />
  );
}

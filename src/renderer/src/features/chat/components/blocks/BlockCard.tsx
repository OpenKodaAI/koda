import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export type BlockCardTone = 'plain' | 'neutral' | 'request' | 'danger' | 'success';

export interface BlockCardProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * A hairline in the state's colour; the surface stays neutral and the header carries the label.
   * `request` (an approval, a question, a form) has no border: a soft shadow lifts it.
   */
  tone?: BlockCardTone;
  /** Narrow cards (links, files, entities, requests) stop at a readable width. */
  narrow?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The one container every rich block shares: surface, hairline border, `rounded-xl`. A card holds
 * rows and text, never another bordered card.
 */
export function BlockCard({ tone = 'neutral', narrow, className, ...props }: BlockCardProps) {
  return (
    <div
      className={cn(
        'relative w-full min-w-0 overflow-hidden rounded-xl',
        tone === 'request' && 'bg-raised shadow-float',
        tone !== 'request' && tone !== 'plain' && 'border bg-surface',
        narrow ? 'max-w-xl' : 'max-w-full',
        tone === 'neutral' && 'border-line',
        tone === 'danger' && 'border-danger-line',
        tone === 'success' && 'border-success-line',
        className,
      )}
      {...props}
    />
  );
}

export interface BlockCardHeaderProps {
  icon?: ReactNode;
  title: ReactNode;
  /** Quiet text after the title (language, counts, "2 of 5"). */
  meta?: ReactNode;
  /** Right-aligned controls. */
  actions?: ReactNode;
  /**
   * `bar`: a 40px strip with a hairline under it, for blocks whose body is an inset (code, diff).
   * `plain` (default): no line; the body follows after a little space.
   */
  variant?: 'plain' | 'bar';
  className?: string;
}

/** The header every block uses: icon · title · meta … actions. */
export function BlockCardHeader({
  icon,
  title,
  meta,
  actions,
  variant = 'plain',
  className,
}: BlockCardHeaderProps) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2',
        variant === 'bar'
          ? 'h-10 border-b border-line pr-1.5 pl-3.5 text-xs'
          : 'min-h-7 px-4 pt-3 text-sm',
        className,
      )}
    >
      {icon ? (
        <span className="flex shrink-0 text-fg-muted [&_svg]:size-4 [&_svg]:stroke-[1.75]">
          {icon}
        </span>
      ) : null}
      <span
        className={cn(
          'min-w-0 truncate font-medium',
          variant === 'bar' ? 'text-fg-secondary' : 'text-fg',
        )}
      >
        {title}
      </span>
      {meta ? <span className="shrink-0 text-xs text-fg-muted tabular">{meta}</span> : null}
      {actions ? (
        <span className="ml-auto flex shrink-0 items-center gap-0.5">{actions}</span>
      ) : null}
    </div>
  );
}

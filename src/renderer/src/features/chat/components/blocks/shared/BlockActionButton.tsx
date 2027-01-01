import { ArrowUpRight } from 'lucide-react';
import { Link as RouterLink } from 'react-router';
import { buttonVariants } from '@/design-system/primitives';
import type { BlockAction } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface BlockActionButtonProps {
  action: BlockAction;
  /** Names the thing the action applies to, for screen readers ("Open · Q4 board deck"). */
  context?: string;
  className?: string;
}

/** A card or row action: an in-app route or an external link. Without an address it does nothing
 * that the app could do, so there is no button. */
export function BlockActionButton({ action, context, className }: BlockActionButtonProps) {
  const label = context ? `${action.label} · ${context}` : undefined;
  const classes = cn(buttonVariants({ variant: 'secondary', size: 'sm' }), className);
  if (action.href?.startsWith('/')) {
    return (
      <RouterLink to={action.href} aria-label={label} className={classes}>
        {action.label}
      </RouterLink>
    );
  }
  if (action.href) {
    return (
      <a href={action.href} target="_blank" rel="noreferrer" aria-label={label} className={classes}>
        {action.label}
        <ArrowUpRight strokeWidth={1.75} className="size-3.5 opacity-60" aria-hidden />
      </a>
    );
  }
  return null;
}

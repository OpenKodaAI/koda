import { Link } from 'react-router';
import { cn } from '@/shared/lib/cn';
import { quietLink } from '../lib/styles';

export interface MoreLinkProps {
  to: string;
  children: string;
  className?: string;
}

/** `+3 more` under a capped list. */
export function MoreLink({ to, children, className }: MoreLinkProps) {
  return (
    <Link
      to={to}
      className={cn(quietLink, 'inline-flex h-6 items-center text-xs text-fg-muted', className)}
    >
      {children}
    </Link>
  );
}

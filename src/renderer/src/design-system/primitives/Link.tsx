import { ArrowUpRight } from 'lucide-react';
import { Slot } from 'radix-ui';
import type { AnchorHTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  /** `default` is the accent; `muted` is grey until hovered (for meta rows). */
  variant?: 'default' | 'muted';
  /** Opens in a new window and shows a small arrow. */
  external?: boolean;
  /** Style a child element (e.g. a router `<Link>`) instead of rendering `<a>`. */
  asChild?: boolean;
  ref?: Ref<HTMLAnchorElement>;
}

/** Inline text link. */
export function Link({
  variant = 'default',
  external = false,
  asChild = false,
  className,
  children,
  ...props
}: LinkProps) {
  const Component = asChild ? Slot.Root : 'a';
  return (
    <Component
      className={cn(
        'inline-flex items-center gap-0.5 rounded-xs underline-offset-2 transition-colors duration-(--duration-fast) ease-out hover:underline',
        variant === 'default' ? 'text-ai' : 'text-fg-muted hover:text-fg',
        className,
      )}
      {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : null)}
      {...props}
    >
      <Slot.Slottable>{children}</Slot.Slottable>
      {external ? <ArrowUpRight aria-hidden className="size-3.5" strokeWidth={1.75} /> : null}
    </Component>
  );
}

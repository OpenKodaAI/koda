import { BrandIcon, Monogram } from '@/design-system/brands';
import type { LinkPreview } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface LinkFaviconProps {
  link: Pick<LinkPreview, 'brand' | 'favicon' | 'site'>;
  /** Pixels. Default 14. */
  size?: number;
  className?: string;
}

/** The site's mark: a known brand's real logo, else its favicon, else a monogram. Decorative. */
export function LinkFavicon({ link, size = 14, className }: LinkFaviconProps) {
  if (link.brand) {
    return (
      <BrandIcon
        brand={link.brand}
        size={size}
        label={null}
        className={cn('shrink-0 text-fg-secondary', className)}
      />
    );
  }
  if (link.favicon) {
    return (
      <img
        src={link.favicon}
        alt=""
        width={size}
        height={size}
        className={cn('shrink-0 rounded-xs', className)}
      />
    );
  }
  return <Monogram text={link.site} size={size} className={cn('text-fg-muted', className)} />;
}

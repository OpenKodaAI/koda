import { BrandIcon } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';

export interface BrandTileProps {
  /** Integration key or MCP server id (`mcp-…`). */
  brand: string;
  /** sm 28 · md 36 · lg 44 · xl 56. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const sizes = {
  sm: { box: 'size-7', icon: 20 },
  md: { box: 'size-9', icon: 26 },
  lg: { box: 'size-11', icon: 34 },
  xl: { box: 'size-14', icon: 48 },
} as const;

/**
 * The integration's logo in its own colours, with nothing behind it. A black mark (GitHub, Notion)
 * takes the text colour, so it reads in both themes.
 */
export function BrandTile({ brand, size = 'md', className }: BrandTileProps) {
  const spec = sizes[size];
  return (
    <span className={cn('flex shrink-0 items-center justify-center text-fg', spec.box, className)}>
      <BrandIcon brand={brand} size={spec.icon} label={null} color />
    </span>
  );
}

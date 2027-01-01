import { brandLabel, type IntegrationBrand } from './labels';
import { Mark } from './Mark';
import { integrationMarks } from './marks';

export interface BrandIconProps {
  /**
   * Integration key (e.g. `github`) or MCP server id (`mcp-…`, drawn with the MCP logo).
   * Keys with no packaged logo render a monogram.
   */
  brand: IntegrationBrand | (string & {});
  /** Pixels: 14, 16 (default), 20, 24 or 32. */
  size?: number;
  /** Accessible name; defaults to the brand's name. `null` makes it decorative. */
  label?: string | null;
  /**
   * Draw the vendor's original logo in its own colours (default). `false` gives the single-colour
   * `currentColor` mark, for places where a logo is only a quiet hint.
   */
  color?: boolean;
  className?: string;
}

/** The integration's real logo, in the vendor's colours by default. */
export function BrandIcon({ brand, size = 16, label, color = true, className }: BrandIconProps) {
  const key = brand.startsWith('mcp-') ? 'mcp' : brand;
  const name = brandLabel(brand);
  return (
    <Mark
      mark={integrationMarks[key as IntegrationBrand]}
      name={name}
      size={size}
      label={label === null ? undefined : (label ?? name)}
      color={color}
      className={className}
    />
  );
}

import type { ProviderBrand } from '@/domain';
import { brandLabel } from './labels';
import { Mark } from './Mark';
import { providerMarks } from './shell-marks';

export interface ProviderIconProps {
  brand: ProviderBrand;
  /** Pixels: 14, 16 (default), 20, 24 or 32. */
  size?: number;
  /** Accessible name; defaults to the brand's name. `null` makes it decorative. */
  label?: string | null;
  /** Draw in the vendor's colours (charts, catalog tiles). Default: monochrome `currentColor`. */
  color?: boolean;
  className?: string;
}

/** The AI provider's real logo. `custom` endpoints get a neutral server icon. */
export function ProviderIcon({
  brand,
  size = 16,
  label,
  color = false,
  className,
}: ProviderIconProps) {
  const name = brandLabel(brand);
  return (
    <Mark
      mark={providerMarks[brand]}
      name={name}
      size={size}
      label={label === null ? undefined : (label ?? name)}
      color={color}
      className={className}
    />
  );
}

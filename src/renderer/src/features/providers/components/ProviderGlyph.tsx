import { Cpu } from 'lucide-react';
import type { Provider } from '@/domain';
import { ProviderIcon } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';

export interface ProviderGlyphProps {
  provider: Pick<Provider, 'id' | 'brand' | 'auth' | 'name'>;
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
 * The provider's logo in its own colours, with nothing behind it; a black mark takes the text colour.
 * Hand-added local servers get a chip, other custom endpoints a server icon.
 */
export function ProviderGlyph({ provider, size = 'md', className }: ProviderGlyphProps) {
  const customLocal = provider.brand === 'custom' && provider.auth === 'local';
  const spec = sizes[size];
  return (
    <span className={cn('flex shrink-0 items-center justify-center text-fg', spec.box, className)}>
      {customLocal ? (
        <Cpu strokeWidth={1.75} style={{ width: spec.icon, height: spec.icon }} aria-hidden />
      ) : (
        <ProviderIcon brand={provider.brand} size={spec.icon} label={null} color />
      )}
    </span>
  );
}

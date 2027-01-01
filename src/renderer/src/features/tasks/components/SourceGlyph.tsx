import { Hexagon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';
import type { TaskSource } from '../lib/meta';

export interface SourceGlyphProps {
  source: TaskSource;
  size?: number;
  className?: string;
}

/** Where the task came from: Koda itself or an integration. */
export function SourceGlyph({ source, size = 14, className }: SourceGlyphProps) {
  const { t } = useTranslation('tasks');
  const label = t(`source.${source}`);
  if (source === 'koda') {
    return (
      <Hexagon
        strokeWidth={1.75}
        role="img"
        aria-label={label}
        style={{ width: size, height: size }}
        className={cn('shrink-0 text-fg-muted', className)}
      />
    );
  }
  return (
    <BrandIcon
      brand={source}
      size={size}
      label={label}
      className={cn('text-fg-muted', className)}
    />
  );
}

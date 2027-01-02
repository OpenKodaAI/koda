import { BrandIcon } from '@/design-system/brands';
import { conceptIcons } from '@/design-system/icons';
import { cn } from '@/shared/lib/cn';
import type { ChatReference } from '../model';

const icons = { task: conceptIcons.task, knowledge: conceptIcons.knowledge };

export interface ReferenceIconProps {
  reference: Pick<ChatReference, 'reference' | 'brand'>;
  size: number;
  className?: string;
}

/** The logo of the service, of MCP for a server, or the icon of a task or a source. */
export function ReferenceIcon({
  reference: { reference, brand },
  size,
  className,
}: ReferenceIconProps) {
  // A logo of one colour keeps the colour of the text, and not that of the mention.
  if (reference === 'integration' || reference === 'server')
    return (
      <BrandIcon
        brand={brand ?? 'mcp'}
        size={size}
        label={null}
        className={cn('text-fg', className)}
      />
    );
  const Icon = icons[reference];
  return <Icon size={size} strokeWidth={1.75} aria-hidden className={cn('shrink-0', className)} />;
}

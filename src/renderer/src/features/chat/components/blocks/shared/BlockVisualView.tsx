import { BrandIcon } from '@/design-system/brands';
import { Avatar } from '@/design-system/primitives';
import type { BlockVisual } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { AgentVisual } from './AgentVisual';
import { blockIcons } from './block-icons';
import { visualTile } from './visual-tile';

export interface BlockVisualViewProps {
  visual: BlockVisual;
  /** Outer size in px: 32 for list rows, 40 for card tiles. */
  size?: 32 | 40 | 48;
  className?: string;
}

const avatarSize = { 32: 'lg', 40: 'xl', 48: 'xl' } as const;

/** The leading visual of a card or list row: an icon or logo on a quiet tile, or an avatar. */
export function BlockVisualView({ visual, size = 32, className }: BlockVisualViewProps) {
  if (visual.kind === 'agent') {
    return (
      <span className={cn('flex shrink-0', className)}>
        <AgentVisual agentId={visual.agentId} size={size} />
      </span>
    );
  }
  if (visual.kind === 'person') {
    return <Avatar name={visual.name} size={avatarSize[size]} className={className} />;
  }
  const Icon = visual.kind === 'icon' ? blockIcons[visual.icon] : undefined;
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center bg-inset text-fg-secondary',
        visualTile[size],
        className,
      )}
    >
      {Icon ? (
        <Icon strokeWidth={1.75} />
      ) : visual.kind === 'brand' ? (
        <BrandIcon
          brand={visual.brand}
          size={size === 32 ? 16 : 20}
          label={null}
          color={size > 32}
        />
      ) : null}
    </span>
  );
}

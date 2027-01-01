import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { isCategoryId, type ContextSegment, type ContextSegmentId } from '../../lib/context-usage';
import { contextColors, hatchStyle } from './context-colors';

export interface ContextBarProps {
  segments: ContextSegment[];
  /** Full text version of the bar (it is an image to assistive tech). */
  label: string;
  /** Tooltip text per segment. */
  describe: (segment: ContextSegment) => string;
  activeId: ContextSegmentId | null;
  onActiveChange: (id: ContextSegmentId | null) => void;
}

/** One thin bar: a solid segment per category, free space as track, the reserve hatched at the end. */
export function ContextBar({
  segments,
  label,
  describe,
  activeId,
  onActiveChange,
}: ContextBarProps) {
  return (
    <div
      role="img"
      aria-label={label}
      className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full"
      onMouseLeave={() => onActiveChange(null)}
    >
      {segments.map((segment) => {
        const dimmed = activeId !== null && activeId !== segment.id;
        return (
          <Tooltip key={segment.id} content={describe(segment)} delayDuration={0} side="top">
            <div
              onMouseEnter={() => onActiveChange(segment.id)}
              style={{
                flexGrow: segment.width,
                flexBasis: 0,
                ...(isCategoryId(segment.id) ? { backgroundColor: contextColors[segment.id] } : {}),
                ...(segment.id === 'buffer' ? hatchStyle : {}),
              }}
              className={cn(
                'h-full min-w-0.5 rounded-xs transition-opacity duration-(--duration-fast)',
                segment.id === 'free' && 'bg-track',
                segment.id === 'buffer' && 'bg-track text-fg-muted',
                dimmed && 'opacity-35',
              )}
            />
          </Tooltip>
        );
      })}
    </div>
  );
}

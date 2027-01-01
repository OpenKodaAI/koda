import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';
import type { AvatarAgent } from './AgentAvatar';
import { mascotPalette } from './color';
import { StackMascot } from './StackMascot';
import { mascotPixels, type MascotSize } from './sizes';

export interface AgentStackProps {
  /** Members; those with an id follow their live mood, and busy ones animate. */
  agents: AvatarAgent[];
  /** Most avatars shown in `row` before collapsing the rest into "+N". */
  max?: number;
  /** Avatar size in `row`; the whole tile in `grid`. */
  size?: MascotSize;
  /**
   * `row`: overlapping avatars. `grid`: up to four mascots packed 2×2 in one square, the group
   * avatar of a channel. `cluster` is the older name of `grid`.
   */
  layout?: 'row' | 'grid' | 'cluster';
  /** Ring separating overlapping avatars, in the colour of the surface behind. */
  ringClassName?: string;
  /** Background of each avatar disc in `row`, matching the surface behind. */
  surfaceClassName?: string;
  /** Spoken name; defaults to the agents' names. `null` hides the stack from assistive tech. */
  label?: string | null;
  className?: string;
}

/** Several agents at once: a channel's members or a task's assignees. */
export function AgentStack({
  agents,
  max = 4,
  size = 'sm',
  layout = 'row',
  ringClassName = 'ring-canvas',
  surfaceClassName = 'bg-canvas',
  label: labelProp,
  className,
}: AgentStackProps) {
  const px = mascotPixels(size);
  const label =
    labelProp === null ? null : (labelProp ?? agents.map((agent) => agent.name).join(', '));
  const a11y: HTMLAttributes<HTMLSpanElement> =
    label === null ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label };

  if (layout !== 'row') {
    return <AgentGrid agents={agents} px={px} a11y={a11y} className={className} />;
  }

  const visible = agents.length > max ? agents.slice(0, max - 1) : agents;
  const rest = agents.length - visible.length;

  return (
    <span {...a11y} className={cn('inline-flex items-center', className)}>
      {visible.map((agent, index) => (
        <span
          key={agent.id ?? agent.name}
          className={cn(
            'relative inline-flex items-center justify-center overflow-hidden rounded-full ring-2',
            surfaceClassName,
            ringClassName,
          )}
          style={{
            width: px,
            height: px,
            marginLeft: index === 0 ? 0 : -Math.round(px * 0.26),
          }}
        >
          <span
            className="absolute inset-0"
            style={{ background: mascotPalette(agent.mascot.hue).soft }}
          />
          <StackMascot
            agent={agent}
            size={Math.round(px * 0.92)}
            style={{ marginTop: px * 0.08 }}
          />
        </span>
      ))}
      {rest > 0 ? (
        <span
          className={cn(
            'relative inline-flex items-center justify-center rounded-full bg-raised font-medium text-fg-muted tabular ring-2',
            px >= 28 ? 'text-xs' : 'text-2xs',
            ringClassName,
          )}
          style={{ width: px, height: px, marginLeft: -Math.round(px * 0.26) }}
        >
          +{rest}
        </span>
      ) : null}
    </span>
  );
}

/** Cells as [left, top, size] fractions of the tile, per member count. */
const cells: Record<number, [number, number, number][]> = {
  1: [[0, 0, 1]],
  2: [
    [-0.02, 0.02, 0.6],
    [0.42, 0.38, 0.6],
  ],
  3: [
    [-0.02, -0.02, 0.54],
    [0.48, -0.02, 0.54],
    [0.23, 0.46, 0.54],
  ],
  4: [
    [-0.02, -0.02, 0.54],
    [0.48, -0.02, 0.54],
    [-0.02, 0.48, 0.54],
    [0.48, 0.48, 0.54],
  ],
};

function AgentGrid({
  agents,
  px,
  a11y,
  className,
}: {
  agents: AgentStackProps['agents'];
  px: number;
  a11y: HTMLAttributes<HTMLSpanElement>;
  className?: string;
}) {
  const overflow = agents.length > 4;
  const shown = overflow ? agents.slice(0, 3) : agents;
  const layout = cells[overflow ? 4 : Math.max(1, shown.length)] ?? cells[4]!;

  return (
    <span
      {...a11y}
      className={cn('relative inline-block shrink-0', className)}
      style={{ width: px, height: px }}
    >
      {shown.map((agent, index) => {
        const [left, top, fraction] = layout[index]!;
        return (
          <StackMascot
            key={agent.id ?? agent.name}
            agent={agent}
            size={Math.round(px * fraction)}
            className="absolute"
            style={{ left: left * px, top: top * px }}
          />
        );
      })}
      {overflow ? (
        <span
          className="absolute flex items-center justify-center rounded-full bg-raised text-2xs font-medium text-fg-muted tabular"
          style={{ left: px * 0.53, top: px * 0.53, width: px * 0.44, height: px * 0.44 }}
        >
          +{agents.length - 3}
        </span>
      ) : null}
    </span>
  );
}

import { UserRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Tooltip } from '@/design-system/primitives';
import { AgentAvatar, mascotPixels, type MascotSize } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';

export interface AssigneeAvatarProps {
  agent: Agent | undefined;
  size?: MascotSize;
  /** Show a tooltip with the agent's name. */
  tooltip?: boolean;
  /** Live status mark. Off in pickers and filters, where the avatar is an identity. */
  showStatus?: boolean;
  animated?: boolean;
  ringClassName?: string;
  className?: string;
}

/**
 * Agent mascot with live mood, or a dashed placeholder when nobody is assigned. The placeholder
 * takes the same box as a mascot of that size, so rows and options line up.
 */
export function AssigneeAvatar({
  agent,
  size = 'sm',
  tooltip = true,
  showStatus = true,
  animated = true,
  ringClassName,
  className,
}: AssigneeAvatarProps) {
  const { t } = useTranslation('tasks');
  const name = agent?.name ?? t('unassigned');
  const px = mascotPixels(size);
  const node = agent ? (
    <AgentAvatar
      agent={agent}
      size={size}
      showStatus={showStatus}
      animated={animated}
      ringClassName={ringClassName}
      className={className}
    />
  ) : (
    <span
      role="img"
      aria-label={name}
      className={cn('flex shrink-0 items-center justify-center', className)}
      style={{ width: px, height: px }}
    >
      <span className="flex size-[72%] items-center justify-center rounded-full border border-dashed border-line-strong text-fg-faint">
        <UserRound strokeWidth={1.75} className="size-[55%]!" />
      </span>
    </span>
  );
  if (!tooltip) return node;
  return (
    <Tooltip content={name}>
      <span className="inline-flex">{node}</span>
    </Tooltip>
  );
}

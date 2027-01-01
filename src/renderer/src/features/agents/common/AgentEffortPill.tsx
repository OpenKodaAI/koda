import type { ReasoningEffort } from '@/domain';
import { EffortPill } from '@/design-system/primitives';
import { useEffortLabels } from '@/shared/models';

export interface AgentEffortPillProps {
  effort: ReasoningEffort;
  size?: 'sm' | 'md';
  className?: string;
}

/** The shared `EffortPill` with the agents' translated level name. */
export function AgentEffortPill({ effort, size, className }: AgentEffortPillProps) {
  const labels = useEffortLabels();
  return <EffortPill effort={effort} label={labels[effort]} size={size} className={className} />;
}

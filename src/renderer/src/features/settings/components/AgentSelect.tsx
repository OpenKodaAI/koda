import { AgentAvatar } from '@/design-system/mascots';
import { Select } from '@/design-system/primitives';
import type { AgentRow } from '../lib/use-agent-rows';

export interface AgentSelectProps {
  agents: readonly AgentRow[];
  /** An agent id, or `''` for `all`. */
  value: string;
  onChange: (id: string) => void;
  /** Text of the choice that means every agent; leave it out when one must be picked. */
  all?: string;
  placeholder?: string;
  /** Text under an agent's name in the list. */
  note?: (agent: AgentRow) => string | undefined;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  /** `plain`: only the words, at the end of a row. */
  variant?: 'fill' | 'plain';
  className?: string;
}

const ALL = 'all';

/** Picks one agent, or all of them. */
export function AgentSelect({ agents, value, onChange, all, note, ...rest }: AgentSelectProps) {
  return (
    <Select
      {...rest}
      value={value || (all ? ALL : '')}
      onValueChange={(next) => onChange(next === ALL ? '' : next)}
      options={[
        ...(all ? [{ value: ALL, label: all }] : []),
        ...agents.map((agent) => ({
          value: agent.id as string,
          label: agent.view.name,
          ...(note?.(agent) ? { description: note(agent) as string } : {}),
          icon: <AgentAvatar agent={agent.view} size="sm" showStatus={false} label={null} />,
        })),
      ]}
    />
  );
}

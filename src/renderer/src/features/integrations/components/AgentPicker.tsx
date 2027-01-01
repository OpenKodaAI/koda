import { Check } from 'lucide-react';
import type { Agent, ID } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';

export interface AgentPickerProps {
  agents: Agent[];
  value: ID[];
  onValueChange: (value: ID[]) => void;
  label: string;
}

/** Toggle chips for choosing several agents at once. */
export function AgentPicker({ agents, value, onValueChange, label }: AgentPickerProps) {
  const toggle = (id: ID) =>
    onValueChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);

  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
      {agents.map((agent) => {
        const on = value.includes(agent.id);
        return (
          <button
            key={agent.id}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(agent.id)}
            className={cn(
              'flex h-12 items-center gap-2.5 rounded-2xl px-2.5 text-left text-sm transition-colors duration-(--duration-fast) active:scale-[0.98]',
              on ? 'bg-selected text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
            )}
          >
            <AgentAvatar agent={agent} size="md" showStatus={false} animated={false} label={null} />
            <span className="min-w-0 flex-1 truncate">{agent.name}</span>
            <span
              className={cn(
                'flex size-4.5 items-center justify-center rounded-full border transition-colors',
                on ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong',
              )}
            >
              {on ? <Check strokeWidth={2.5} className="size-3" /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

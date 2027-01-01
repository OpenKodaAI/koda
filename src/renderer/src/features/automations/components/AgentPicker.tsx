import { useTranslation } from 'react-i18next';
import type { AgentView } from '@/services';
import { AgentAvatar } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import { roleLabel } from '@/shared/lib/role-label';

export interface AgentPickerProps {
  agents: AgentView[];
  value: string;
  onChange: (agentId: string) => void;
}

/** The team in a row of characters; one is chosen (radio semantics, arrow keys move). */
export function AgentPicker({ agents, value, onChange }: AgentPickerProps) {
  const { t } = useTranslation('automations');
  const move = (index: number, step: number) => {
    const next = agents[(index + step + agents.length) % agents.length];
    if (!next) return;
    onChange(next.coreId);
    document.getElementById(`agent-pick-${next.coreId}`)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={t('form.who')} className="-ml-1 flex flex-wrap gap-1">
      {agents.map((agent, index) => {
        const selected = agent.coreId === value;
        return (
          <button
            key={agent.coreId}
            id={`agent-pick-${agent.coreId}`}
            type="button"
            role="radio"
            aria-checked={selected}
            title={roleLabel(agent.role)}
            tabIndex={
              selected || (index === 0 && !agents.some((row) => row.coreId === value)) ? 0 : -1
            }
            onClick={() => onChange(agent.coreId)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(index, 1);
              else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(index, -1);
              else return;
              event.preventDefault();
            }}
            className={cn(
              'flex w-16 min-w-0 flex-col items-center gap-1 rounded-lg px-1 pt-2 pb-1.5 outline-none',
              'transition-colors duration-(--duration-fast) focus-visible:outline-2 focus-visible:outline-ring',
              selected ? 'bg-selected text-fg' : 'text-fg-secondary hover:bg-hover hover:text-fg',
            )}
          >
            <AgentAvatar
              agent={agent}
              mood="idle"
              size="md"
              showStatus={false}
              animated={selected}
              label={null}
            />
            <span className={cn('w-full truncate text-center text-xs', selected && 'font-medium')}>
              {agent.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}

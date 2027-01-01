import { MessageSquare, Plus, SearchX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, EmptyState } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import type { Agent } from '@/domain';
import { directChatRoute } from '@/services';

export interface TasksEmptyProps {
  /** `none`: the workspace has no tasks; `filtered`: filters hide everything. */
  kind: 'none' | 'filtered';
  lead?: Agent;
  onCreate: () => void;
  onClearFilters: () => void;
}

/** Designed empty states for the board and the list. */
export function TasksEmpty({ kind, lead, onCreate, onClearFilters }: TasksEmptyProps) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const ask = async (agent: Agent) => {
    const route = await directChatRoute(agent.id);
    if (route) void navigate(route);
  };

  if (kind === 'filtered') {
    return (
      <EmptyState
        className="h-full"
        icon={
          lead ? (
            <Mascot spec={lead.mascot} mood="thinking" size="xl" />
          ) : (
            <SearchX strokeWidth={1.75} />
          )
        }
        title={t('empty.filteredTitle')}
        description={t('empty.filteredHint')}
        action={
          <Button variant="secondary" onClick={onClearFilters}>
            {t('filters.clearAll')}
          </Button>
        }
      />
    );
  }

  return (
    <EmptyState
      className="h-full"
      icon={lead ? <Mascot spec={lead.mascot} mood="idle" size="xl" /> : undefined}
      title={t('empty.title')}
      description={lead ? t('empty.hint', { name: lead.name }) : t('empty.hintNoLead')}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="primary" icon={<Plus strokeWidth={1.75} />} onClick={onCreate}>
            {t('empty.create')}
          </Button>
          {lead ? (
            <Button
              variant="secondary"
              icon={<MessageSquare strokeWidth={1.75} />}
              onClick={() => void ask(lead)}
            >
              {t('empty.askLead', { name: lead.name })}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

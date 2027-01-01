import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, toast } from '@/design-system/primitives';
import { useCommand, usePagedQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { GroupNotice } from '../safety/GroupNotice';

/** Agents put away: they keep everything and come back as they were (L10 §5.4). */
export function ArchivedAgents() {
  const { t } = useTranslation('settings');
  const list = usePagedQuery('agents.list', { state: 'archived' });
  const restore = useCommand('agents.unarchive');
  const bring = async (id: `agt_${string}`, name: string) => {
    if (await restore.run({ id }))
      toast({ tone: 'success', title: t('agentSettings.archived.restored', { name }) });
  };
  return (
    <SettingGroup advanced id="archivedAgents" description={t('rows.archivedAgents.description')}>
      <GroupNotice query={list}>
        {list.items.length === 0 ? (
          <p className="py-4 text-sm text-fg-muted">{t('agentSettings.archived.empty')}</p>
        ) : (
          list.items.map((agent) => (
            <div key={agent.id} className="flex items-center gap-3 py-2.5">
              <AgentAvatar
                agent={{ name: agent.name, mascot: agent.mascot }}
                size="sm"
                showStatus={false}
                animated={false}
                label={null}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-fg">{agent.name}</span>
                <span className="truncate text-xs text-fg-muted">{agent.role}</span>
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={restore.state === 'pending'}
                aria-label={t('agentSettings.archived.restoreNamed', { name: agent.name })}
                onClick={() => void bring(agent.id, agent.name)}
              >
                {t('agentSettings.archived.restore')}
              </Button>
            </div>
          ))
        )}
        {list.hasMore ? (
          <Button size="sm" variant="ghost" onClick={() => void list.fetchNext()}>
            {t('safety.more')}
          </Button>
        ) : null}
      </GroupNotice>
    </SettingGroup>
  );
}

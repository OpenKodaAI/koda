import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, ScrollArea, Tabs } from '@/design-system/primitives';
import { Mascot, MascotLoader } from '@/design-system/mascots';
import { useAgentTasks } from '../store/use-agent-tasks';
import { useAgent } from '../store/use-agents';
import { HomeFilesTab } from './HomeFilesTab';
import { HomeOverviewTab } from './HomeOverviewTab';
import { HomeSettingsTab } from './HomeSettingsTab';
import { HomeTasksTab } from './HomeTasksTab';

export interface AgentHomePanelProps {
  agentId: string;
  /**
   * The open conversation's context usage, shown on the Home tab under "Context". The host
   * (chat) renders it, so this feature does not depend on the chat feature.
   */
  contextUsage?: ReactNode;
  /** What the agents made in the conversation the panel sits next to: first on the Home tab. */
  madeHere?: ReactNode;
  /** Files shared in the conversation the panel sits next to, shown first on the Files tab. */
  sharedFiles?: ReactNode;
}

type PanelTab = 'home' | 'tasks' | 'files' | 'settings';

/**
 * Right-panel content beside a direct chat: the agent's home, tasks, files and quick settings.
 * Self-sufficient (loads its own data) and designed for a 280–640px wide panel.
 */
export function AgentHomePanel({
  agentId,
  contextUsage,
  madeHere,
  sharedFiles,
}: AgentHomePanelProps) {
  const { t } = useTranslation('agents');
  const [tab, setTab] = useState<PanelTab>('home');
  const agent = useAgent(agentId);
  const tasks = useAgentTasks(agentId);

  if (agent.status === 'loading') {
    return <MascotLoader variant="page" />;
  }

  if (!agent.data) {
    return (
      <EmptyState
        size="sm"
        icon={
          <Mascot
            spec={{ seed: agentId, shape: 'bean', hue: 'coral', accessory: 'none' }}
            mood="sleeping"
            size="xl"
          />
        }
        title={t('home.missing')}
      />
    );
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-4 pt-4 pb-1">
        <Tabs
          size="sm"
          value={tab}
          onValueChange={(value) => setTab(value as PanelTab)}
          label={t('home.tabsLabel')}
          items={[
            { value: 'home', label: t('home.tabs.home') },
            { value: 'tasks', label: t('home.tabs.tasks'), count: tasks.openCount || undefined },
            { value: 'files', label: t('home.tabs.files') },
            { value: 'settings', label: t('home.tabs.settings') },
          ]}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {tab === 'home' ? (
            <HomeOverviewTab
              agent={agent.data}
              tasks={tasks}
              contextUsage={contextUsage}
              madeHere={madeHere}
            />
          ) : null}
          {tab === 'tasks' ? <HomeTasksTab agent={agent.data} tasks={tasks} /> : null}
          {tab === 'files' ? <HomeFilesTab agent={agent.data} sharedFiles={sharedFiles} /> : null}
          {tab === 'settings' ? <HomeSettingsTab agent={agent.data} /> : null}
        </div>
      </ScrollArea>
    </div>
  );
}

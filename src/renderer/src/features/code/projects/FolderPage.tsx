import { Folder, GitBranch, MessageSquarePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AgentAvatar, Mascot } from '@/design-system/mascots';
import { Button, EmptyState, Menu, MenuItem, MenuLabel } from '@/design-system/primitives';
import { coreEntityId, legacyEntityId, useCommand, useDataLayer } from '@/services';
import { projectInput, treeInput, type Project, type RepoDetails } from '@/services/code';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { WorktreePanel } from '../changes/WorktreePanel';
import { useAgents } from '../hooks/use-agents';
import { CommandError } from '../shared/CommandError';

/**
 * A project that is a folder without a Git repository (L20 §5.1). Agents and terminals work in it.
 * What needs Git is not there, and this page says why, once, instead of each part of it failing.
 */
export function FolderPage({ repo }: { repo: Project<RepoDetails> }) {
  const { t } = useTranslation('code');
  const local = useDataLayer().target !== 'pwa';
  const start = useCommand('code.startGit');
  const { folder } = repo;
  usePageTab({ title: repo.name, icon: <Folder strokeWidth={1.75} /> });
  const tree = repo.worktrees.find((item) => item.primary) ?? repo.worktrees[0];
  const around = folder?.inside
    ? t('folder.inside', { name: folder.inside })
    : folder?.contains.length
      ? t('folder.contains', { names: folder.contains.join(', ') })
      : t('folder.without');
  return (
    <>
      <EmptyState
        className="h-full"
        icon={
          <Mascot
            spec={{ seed: 'plain-folder', shape: 'bean', hue: 'sky', accessory: 'none' }}
            size="xl"
          />
        }
        title={t('folder.title')}
        description={around}
        action={
          <div className="flex flex-col items-center gap-3">
            <div className="flex flex-wrap justify-center gap-2">
              {tree?.state === 'ready' && repo.trust === 'trusted' ? (
                <StartChat worktreeId={tree.id} />
              ) : null}
              {local && folder?.canStartGit ? (
                <Button
                  variant="ghost"
                  icon={<GitBranch strokeWidth={1.75} />}
                  loading={start.state === 'pending'}
                  onClick={() => void start.run(projectInput(repo.id))}
                >
                  {t('folder.startGit')}
                </Button>
              ) : null}
            </div>
            <CommandError error={start.error} />
          </div>
        }
      />
      {tree ? (
        <RightPanelContent>
          <WorktreePanel repo={repo} worktree={tree} />
        </RightPanelContent>
      ) : null}
    </>
  );
}

/** Opens a chat whose agent works in this folder. */
function StartChat({ worktreeId }: { worktreeId: string }) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const { list } = useAgents();
  const create = useCommand('conversations.create');
  async function open(agentId: string) {
    const made = await create.run({
      kind: 'session',
      agentIds: [coreEntityId('agt', agentId) as `agt_${string}`],
      ...(treeInput(worktreeId) as { worktreeId: `wtr_${string}` }),
    });
    if (made) void navigate(`/chat/${legacyEntityId(made.id)}`);
  }
  return (
    <>
      <Menu
        trigger={
          <Button
            variant="primary"
            icon={<MessageSquarePlus strokeWidth={1.75} />}
            loading={create.state === 'pending'}
            disabled={list.length === 0}
          >
            {t('folder.startChat')}
          </Button>
        }
      >
        <MenuLabel>{t('folder.chooseAgent')}</MenuLabel>
        {list.map((agent) => (
          <MenuItem
            key={agent.id}
            icon={<AgentAvatar agent={agent} size="sm" label={null} />}
            onSelect={() => void open(agent.id)}
          >
            {agent.name}
          </MenuItem>
        ))}
      </Menu>
      <CommandError error={create.error} />
    </>
  );
}

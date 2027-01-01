import { runCommand } from '@/services';
import { toast } from '@/design-system/primitives';
import { ArrowRightLeft, Copy, CopyPlus, Ellipsis, Globe, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent, Skill } from '@/domain';
import { AgentAvatar } from '@/design-system/mascots';
import { IconButton, Menu, MenuItem, MenuSeparator, MenuSub } from '@/design-system/primitives';

export interface SkillMenuProps {
  skill: Skill;
  agents: Agent[];
  /** Unsaved edits: actions that work on the saved skill wait until it is saved. */
  dirty: boolean;
  onDuplicate: () => void;
  onCopyToAgent: (agentId: string) => void;
  onMove: (agentId: string | null) => void;
  onDelete: () => void;
}

const icon = { strokeWidth: 1.75 } as const;

/** `⋯` in the editor footer: duplicate, copy or move between the library and agents, delete. */
export function SkillMenu({
  skill,
  agents,
  dirty,
  onDuplicate,
  onCopyToAgent,
  onMove,
  onDelete,
}: SkillMenuProps) {
  const { t } = useTranslation('agents');
  const builtIn = skill.source === 'built-in';
  const others = agents.filter((agent) => agent.id !== skill.agentId);
  const avatar = (agent: Agent) => (
    <AgentAvatar agent={agent} size="sm" showStatus={false} animated={false} label={null} />
  );

  return (
    <Menu
      align="start"
      side="top"
      trigger={
        <IconButton label={t('skills.editor.more')} variant="ghost">
          <Ellipsis {...icon} />
        </IconButton>
      }
    >
      <MenuItem
        disabled={dirty}
        onSelect={() => {
          void runCommand('skills.export', { ids: [skill.id] })
            .then(({ path }) => toast({ tone: 'success', title: t('transfer.exported', { path }) }))
            .catch(() => undefined);
        }}
      >
        {t('transfer.export')}
      </MenuItem>
      {builtIn ? null : (
        <MenuItem icon={<CopyPlus {...icon} />} onSelect={onDuplicate} disabled={dirty}>
          {t('skills.menu.duplicate')}
        </MenuItem>
      )}
      {skill.scope === 'global' ? (
        <MenuSub label={t('skills.menu.copyTo')} icon={<Copy {...icon} />} disabled={dirty}>
          {agents.map((agent) => (
            <MenuItem key={agent.id} icon={avatar(agent)} onSelect={() => onCopyToAgent(agent.id)}>
              {agent.name}
            </MenuItem>
          ))}
        </MenuSub>
      ) : (
        <MenuItem icon={<Globe {...icon} />} onSelect={() => onMove(null)} disabled={dirty}>
          {t('skills.menu.moveGlobal')}
        </MenuItem>
      )}
      <MenuItem
        disabled={dirty}
        onSelect={() => {
          void runCommand('skills.export', { ids: [skill.id] })
            .then(({ path }) => toast({ tone: 'success', title: t('transfer.exported', { path }) }))
            .catch(() => undefined);
        }}
      >
        {t('transfer.export')}
      </MenuItem>
      {builtIn ? null : (
        <MenuSub
          label={t(skill.scope === 'global' ? 'skills.menu.makeSpecific' : 'skills.menu.moveTo')}
          icon={<ArrowRightLeft {...icon} />}
          disabled={dirty}
        >
          {others.map((agent) => (
            <MenuItem key={agent.id} icon={avatar(agent)} onSelect={() => onMove(agent.id)}>
              {agent.name}
            </MenuItem>
          ))}
        </MenuSub>
      )}
      <MenuItem
        disabled={dirty}
        onSelect={() => {
          void runCommand('skills.export', { ids: [skill.id] })
            .then(({ path }) => toast({ tone: 'success', title: t('transfer.exported', { path }) }))
            .catch(() => undefined);
        }}
      >
        {t('transfer.export')}
      </MenuItem>
      {builtIn ? null : (
        <>
          <MenuSeparator />
          <MenuItem tone="danger" icon={<Trash2 {...icon} />} onSelect={onDelete}>
            {t('skills.menu.delete')}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

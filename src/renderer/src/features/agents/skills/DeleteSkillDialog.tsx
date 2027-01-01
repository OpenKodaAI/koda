import { useTranslation } from 'react-i18next';
import type { Agent, Skill } from '@/domain';
import { ConfirmDialog } from '@/design-system/primitives';
import { skillUsers } from '../lib/skills';

export interface DeleteSkillDialogProps {
  skill: Skill | undefined;
  agents: Agent[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

const SHOWN = 3;

/** Names the agents that lose the skill before it goes. */
export function DeleteSkillDialog({
  skill,
  agents,
  open,
  onOpenChange,
  onConfirm,
}: DeleteSkillDialogProps) {
  const { t, i18n } = useTranslation('agents');
  const users = skill ? skillUsers(skill, agents) : [];
  const names = users.map((agent) => agent.name);
  const list =
    names.length > SHOWN
      ? new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format([
          ...names.slice(0, SHOWN),
          t('skills.delete.more', { count: names.length - SHOWN }),
        ])
      : new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(names);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      tone="danger"
      title={t('skills.delete.title', { title: skill?.title ?? '' })}
      description={
        users.length === 0
          ? t('skills.delete.nobody')
          : t('skills.delete.description', { count: users.length, list })
      }
      confirmLabel={t('skills.delete.confirm')}
      cancelLabel={t('common:actions.cancel')}
      closeLabel={t('common:actions.close')}
      onConfirm={onConfirm}
    />
  );
}

import { useTranslation } from 'react-i18next';
import type { Skill } from '@/domain';
import { runCommand, type AgentView } from '@/services';
import { toast } from '@/design-system/primitives';
import type { SkillPlacement } from '../lib/skills';
import { useSkillsStore } from '../store/skills-store';
import { placementOf } from './skill-commands';

export function useSkillActions(agents: AgentView[]) {
  const { t } = useTranslation('agents');
  const openSkill = useSkillsStore((s) => s.openSkill);
  const nameOf = (id?: string) => agents.find((a) => a.id === id)?.name ?? '';
  const failed = () => toast({ tone: 'danger', title: t('library.failed') });
  function duplicate(skill: Skill) {
    void runCommand('skills.duplicate', { id: skill.id })
      .then((copy) => {
        openSkill(copy.id);
        toast({ tone: 'success', title: t('skills.toast.duplicated', { title: copy.title }) });
      })
      .catch(failed);
  }
  function copyToAgent(skill: Skill, agentId: string) {
    void runCommand('skills.copy', {
      id: skill.id,
      title: skill.title,
      suffix: 'copy',
      placement: placementOf({ scope: 'agent', agentId }),
    })
      .then((copy) => {
        openSkill(copy.id);
        toast({ tone: 'success', title: t('skills.toast.copied', { name: nameOf(agentId) }) });
      })
      .catch(failed);
  }
  function move(skill: Skill, placement: SkillPlacement) {
    const id = skill.id;
    void runCommand('skills.move', { id, placement: placementOf(placement) })
      .then(() => {
        openSkill(id);
        toast({
          title:
            placement.scope === 'global'
              ? t('skills.toast.movedGlobal', { title: skill.title })
              : t('skills.toast.movedAgent', {
                  title: skill.title,
                  name: nameOf(placement.agentId),
                }),
          action: {
            label: t('common:actions.undo'),
            onClick: () => {
              void runCommand('skills.move', { id, placement: placementOf(skill) })
                .then(() => openSkill(id))
                .catch(failed);
            },
          },
        });
      })
      .catch(failed);
  }
  function destroy({ id, title }: Skill) {
    void runCommand('skills.delete', { id })
      .then(() => {
        useSkillsStore.getState().closeEditor();
        toast({
          title: t('skills.toast.deleted', { title }),
          action: {
            label: t('common:actions.undo'),
            onClick: () => {
              void runCommand('skills.restore', { id }).catch(failed);
            },
          },
        });
      })
      .catch(failed);
  }
  return { duplicate, copyToAgent, move, destroy };
}

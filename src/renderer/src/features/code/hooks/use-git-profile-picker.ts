import { useTranslation } from 'react-i18next';
import type { ID, Repo } from '@/domain';
import { toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { projectInput, useGitProfiles } from '@/services/code';
import { gitProfileChoice } from '../lib/git-profile-options';

/** Undo is another validated assignment. It cannot roll back unrelated profile changes. */
export function useGitProfilePicker(
  repo: Pick<Repo, 'id' | 'owner' | 'name' | 'host' | 'gitProfileId'>,
) {
  const { t } = useTranslation('code');
  const { profiles, status } = useGitProfiles();
  const assign = useCommand('code.updateProject');
  const previous = repo.gitProfileId ?? null;
  const choice = gitProfileChoice(profiles, repo.host, previous);
  const input = projectInput(repo.id);
  const choose = async (gitProfileId: ID | null) => {
    if (gitProfileId === previous || assign.state === 'pending') return;
    const saved = await assign.run({ ...input, gitProfileId });
    if (!saved) return;
    const after = gitProfileChoice(profiles, repo.host, saved.gitProfileId ?? null);
    const label = after.options.find((option) => option.checked)?.profile.label ?? '';
    const project = `${repo.owner}/${repo.name}`;
    toast({
      title: gitProfileId
        ? t('profile.nowUses', { project, label })
        : t('profile.nowFollows', { project, label }),
      action: {
        label: t('common:actions.undo'),
        onClick: () => {
          void assign.run({ ...input, gitProfileId: previous });
        },
      },
    });
  };

  return { ...choice, choose, status };
}

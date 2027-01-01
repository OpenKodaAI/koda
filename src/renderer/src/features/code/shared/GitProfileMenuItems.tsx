import { RotateCcw, Settings2, UserRoundPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Repo } from '@/domain';
import { MenuItem, MenuSeparator } from '@/design-system/primitives';
import { useGitProfilePicker } from '../hooks/use-git-profile-picker';
import { GitProfileOptions } from './GitProfileOptions';

export interface GitProfileMenuItemsProps {
  repo: Repo;
}

const icon = { strokeWidth: 1.75 } as const;

/**
 * The body of every Git profile picker: the profiles as radio items, "Use the default profile"
 * when the project has its own pick, and a way to Settings → Git. Rendered inside the code
 * header's menu and the sidebar project row's submenu, so both look and read the same.
 */
export function GitProfileMenuItems({ repo }: GitProfileMenuItemsProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const { options, value, inherited, choose, status } = useGitProfilePicker(repo);
  const fallback = options.find((option) => option.profile.isDefault && !option.blocked)?.profile;

  if (status !== 'ready')
    return <MenuItem onSelect={() => navigate('/settings/git')}>{t('profile.manage')}</MenuItem>;
  if (options.length === 0) {
    return (
      <MenuItem icon={<UserRoundPlus {...icon} />} onSelect={() => navigate('/settings/git')}>
        {t('profile.add')}
      </MenuItem>
    );
  }

  return (
    <>
      <GitProfileOptions options={options} value={value} onChoose={choose} />
      {!inherited && fallback ? (
        <MenuItem icon={<RotateCcw {...icon} />} onSelect={() => choose(null)}>
          {t('profile.useDefault')}
          <span className="text-fg-muted"> · {fallback.label}</span>
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuItem icon={<Settings2 {...icon} />} onSelect={() => navigate('/settings/git')}>
        {t('profile.manage')}
      </MenuItem>
    </>
  );
}

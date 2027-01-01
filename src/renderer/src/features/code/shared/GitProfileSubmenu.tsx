import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Repo } from '@/domain';
import { MenuSub } from '@/design-system/primitives';
import { GitProfileMenuItems } from './GitProfileMenuItems';

export interface GitProfileSubmenuProps {
  repo: Repo;
}

/** "Git profile ›" for a project's menu elsewhere in the app (the sidebar's project rows). */
export function GitProfileSubmenu({ repo }: GitProfileSubmenuProps) {
  const { t } = useTranslation('code');
  return (
    <MenuSub label={t('profile.label')} icon={<KeyRound strokeWidth={1.75} />}>
      <div className="w-80">
        <GitProfileMenuItems repo={repo} />
      </div>
    </MenuSub>
  );
}

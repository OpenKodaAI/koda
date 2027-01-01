import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { Repo } from '@/domain';
import { Menu, MenuLabel } from '@/design-system/primitives';
import { GitProfileMenuItems } from './GitProfileMenuItems';

export interface GitProfileMenuProps {
  repo: Repo;
  /** The button that opens the picker. */
  trigger: ReactElement;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
}

/** Picks the Git profile agents use in a project: its own choice or the default. */
export function GitProfileMenu({ repo, trigger, side, align = 'end' }: GitProfileMenuProps) {
  const { t } = useTranslation('code');
  return (
    <Menu trigger={trigger} side={side} align={align} contentClassName="w-80">
      <MenuLabel>{t('profile.title')}</MenuLabel>
      <GitProfileMenuItems repo={repo} />
    </Menu>
  );
}

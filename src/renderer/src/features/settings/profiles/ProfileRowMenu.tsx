import { BadgeCheck, CopyPlus, Ellipsis, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { GitProfile } from '@/domain';
import { IconButton, Menu, MenuItem, MenuSeparator } from '@/design-system/primitives';

export interface ProfileRowMenuProps {
  profile: GitProfile;
  onMakeDefault: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}

const icon = { strokeWidth: 1.75 } as const;

/** `⋯` at the end of a profile row: make default, duplicate, remove. */
export function ProfileRowMenu({
  profile,
  onMakeDefault,
  onDuplicate,
  onRemove,
}: ProfileRowMenuProps) {
  const { t } = useTranslation('settings');
  return (
    <Menu
      align="end"
      trigger={
        <IconButton label={t('profiles.menu', { label: profile.label })} size="sm">
          <Ellipsis {...icon} />
        </IconButton>
      }
    >
      {profile.isDefault ? null : (
        <MenuItem icon={<BadgeCheck {...icon} />} onSelect={onMakeDefault}>
          {t('profiles.makeDefault')}
        </MenuItem>
      )}
      <MenuItem icon={<CopyPlus {...icon} />} onSelect={onDuplicate}>
        {t('profiles.duplicate')}
      </MenuItem>
      <MenuSeparator />
      <MenuItem tone="danger" icon={<Trash2 {...icon} />} onSelect={onRemove}>
        {t('profiles.remove')}
      </MenuItem>
    </Menu>
  );
}

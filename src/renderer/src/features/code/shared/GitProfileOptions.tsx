import { useTranslation } from 'react-i18next';
import { brandLabel, GitProviderMark } from '@/design-system/brands';
import { MenuRadioGroup, MenuRadioItem } from '@/design-system/primitives';
import { authorLine } from '@/shared/git-profiles';
import type { GitProfileOption } from '../lib/git-profile-options';

export interface GitProfileOptionsProps {
  options: GitProfileOption[];
  value: string;
  onChoose: (profileId: string) => void;
}

/** The profiles a project can work as, as radio items; other services are disabled with the reason. */
export function GitProfileOptions({ options, value, onChoose }: GitProfileOptionsProps) {
  const { t } = useTranslation('code');
  return (
    <MenuRadioGroup value={value} onValueChange={onChoose}>
      {options.map(({ profile, blocked }) => (
        <MenuRadioItem
          key={profile.id}
          value={profile.id}
          disabled={Boolean(blocked)}
          description={
            blocked ? (
              <span className="text-fg-muted">
                {t('profile.blocked', {
                  service: brandLabel(blocked.provider),
                  host: brandLabel(blocked.host),
                })}
              </span>
            ) : (
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{authorLine(profile)}</span>
                {profile.handle ? <span className="truncate">{profile.handle}</span> : null}
              </span>
            )
          }
          icon={<GitProviderMark provider={profile.provider} />}
        >
          {profile.label}
          {profile.isDefault ? (
            <span className="ml-2 text-xs text-fg-muted">{t('profile.default')}</span>
          ) : null}
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
}

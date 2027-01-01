import { Keyboard, Languages, LogOut, Palette, UserRound } from 'lucide-react';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Locale, ThemePreference } from '@/domain';
import {
  Menu,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
} from '@/design-system/primitives';
import { PhoneMenuItems } from '@/features/phone';
import { KODA_TARGET } from '@/services';
import { usePreferences } from '@/shared/preferences';
import { useFooterLinks } from '../hooks/use-footer-links';

export interface UserMenuProps {
  trigger: ReactElement;
  /** `null` when the profile has no email (L26 §5.3). */
  email?: string | null;
  side?: 'top' | 'right';
}

const themes: ThemePreference[] = ['dark', 'light', 'system'];
const locales: Locale[] = ['en', 'pt-BR'];
const icon = { strokeWidth: 1.75 } as const;

/**
 * Quits through main's quit gate (L01 §5.5) on every platform, macOS included. Without the
 * desktop bridge (the web build) it closes the window.
 */
function quitKoda() {
  if (window.koda) window.koda.quit();
  else window.close();
}

/** Account menu: profile, workspace utilities (integrations, models, settings, help), theme and language submenus, shortcuts, Quit Koda. */
export function UserMenu({ trigger, email, side = 'top' }: UserMenuProps) {
  const { t } = useTranslation('sidebar');
  const navigate = useNavigate();
  const theme = usePreferences((state) => state.theme);
  const locale = usePreferences((state) => state.locale);
  const setPreferences = usePreferences((state) => state.set);
  const links = useFooterLinks();

  return (
    <Menu trigger={trigger} side={side} align="start" contentClassName="min-w-56">
      {email ? <MenuLabel className="font-normal">{email}</MenuLabel> : null}
      <MenuItem icon={<UserRound {...icon} />} onSelect={() => navigate('/settings/profile')}>
        {t('footer.profile')}
      </MenuItem>
      <MenuSeparator />
      {links.map(({ id, icon: Icon, label, kbd, run }) => (
        <MenuItem key={id} icon={<Icon {...icon} />} kbd={kbd} onSelect={() => run()}>
          {label}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuSub label={t('footer.theme')} icon={<Palette {...icon} />}>
        <MenuRadioGroup
          value={theme}
          onValueChange={(value) => setPreferences({ theme: value as ThemePreference })}
        >
          {themes.map((value) => (
            <MenuRadioItem key={value} value={value}>
              {t(`footer.themes.${value}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSub>
      <MenuSub label={t('footer.language')} icon={<Languages {...icon} />}>
        <MenuRadioGroup
          value={locale}
          onValueChange={(value) => setPreferences({ locale: value as Locale })}
        >
          {locales.map((value) => (
            <MenuRadioItem key={value} value={value}>
              {t(`footer.languages.${value}`)}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSub>
      {KODA_TARGET === 'pwa' ? null : (
        <MenuItem
          icon={<Keyboard {...icon} />}
          kbd={['mod', '/']}
          onSelect={() => navigate('/settings/shortcuts')}
        >
          {t('footer.shortcuts')}
        </MenuItem>
      )}
      {/* L26 §5.3: there is no account to sign out of. On a paired device the item revokes it (L24). */}
      {KODA_TARGET === 'pwa' ? (
        <PhoneMenuItems />
      ) : (
        <>
          <MenuSeparator />
          <MenuItem icon={<LogOut {...icon} />} kbd={['mod', 'Q']} onSelect={quitKoda}>
            {t('footer.quit')}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

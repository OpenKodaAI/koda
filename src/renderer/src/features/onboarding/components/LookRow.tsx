import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '@/design-system/primitives';
import type { Locale, ThemePreference } from '@/domain';
import { runCommand } from '@/services';
import { usePreferences } from '@/shared/preferences';

const THEMES = [
  { value: 'light', Icon: Sun },
  { value: 'dark', Icon: Moon },
  { value: 'system', Icon: Monitor },
] as const;

/**
 * Theme and language on the first page, applied while the person looks at it. Agents reply in the
 * chosen language too (`agentLocale`, L26 §5.9).
 */
export function LookRow() {
  const { t } = useTranslation('onboarding');
  const theme = usePreferences((state) => state.theme);
  const locale = usePreferences((state) => state.locale);
  const set = usePreferences((state) => state.set);
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <SegmentedControl<Locale>
        size="sm"
        aria-label={t('style.language')}
        value={locale}
        onValueChange={(value) => {
          set({ locale: value });
          void runCommand('settings.set', { key: 'agentLocale', value }).catch(() => undefined);
        }}
        options={[
          { value: 'en', label: 'English' },
          { value: 'pt-BR', label: 'Português' },
        ]}
      />
      <SegmentedControl<ThemePreference>
        size="sm"
        aria-label={t('style.theme')}
        value={theme}
        onValueChange={(value) => set({ theme: value })}
        options={THEMES.map(({ value, Icon }) => ({
          value,
          label: (
            <>
              <Icon strokeWidth={1.75} className="size-3.5" aria-hidden />
              <span className="sr-only">{t(`style.themes.${value}`)}</span>
            </>
          ),
        }))}
      />
    </div>
  );
}

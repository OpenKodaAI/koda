import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ThemePreference } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { usePreferences } from '@/shared/preferences';
import { useSave } from '../lib/use-save';
import { ThemePreview } from './ThemePreview';

const THEMES: ThemePreference[] = ['dark', 'light', 'system'];

/** Three live preview cards; picking one switches the whole app at once. */
export function ThemeCards() {
  const { t } = useTranslation('settings');
  const theme = usePreferences((s) => s.theme);
  const save = useSave();

  return (
    <div role="radiogroup" aria-label={t('rows.theme.label')} className="grid grid-cols-3 gap-3">
      {THEMES.map((value) => {
        const selected = theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => save.preferences('theme', { theme: value })}
            className="group flex flex-col gap-2 text-left"
          >
            <span
              className={cn(
                'relative block aspect-[16/10] overflow-hidden rounded-lg border transition-[border-color,box-shadow] duration-(--duration-fast)',
                selected
                  ? 'border-fg ring-2 ring-fg/15'
                  : 'border-line group-hover:border-line-strong',
              )}
            >
              {value === 'system' ? (
                <>
                  <ThemePreview theme="dark" className="absolute inset-0" />
                  <ThemePreview
                    theme="light"
                    className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]"
                  />
                </>
              ) : (
                <ThemePreview theme={value} />
              )}
              {selected ? (
                <span className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full bg-accent text-accent-fg shadow-sm">
                  <Check strokeWidth={2.5} className="size-2.5" />
                </span>
              ) : null}
            </span>
            <span
              className={cn(
                'px-0.5 text-sm',
                selected ? 'font-medium text-fg' : 'text-fg-secondary',
              )}
            >
              {t(`options.theme.${value}`)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

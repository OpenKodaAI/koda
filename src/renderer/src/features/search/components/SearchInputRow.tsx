import { Command } from 'cmdk';
import { Search, X } from 'lucide-react';
import { Dialog as RDialog } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Button, Kbd } from '@/design-system/primitives';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import type { Scope } from '../lib/scope';
import type { SearchMode } from '../store';

export interface SearchInputRowProps {
  value: string;
  onValueChange: (value: string) => void;
  scope: Scope | null;
  mode?: SearchMode;
  onClearScope: () => void;
}

/** 48px row: search icon, active scope chip, the input and an Esc hint, or on a phone a button to leave. */
export function SearchInputRow({
  value,
  onValueChange,
  scope,
  mode = 'navigate',
  onClearScope,
}: SearchInputRowProps) {
  const { t, i18n } = useTranslation('search');
  const narrow = useNarrowWindow();
  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 px-4">
      <Search strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
      {scope ? (
        <span className="inline-flex h-6 shrink-0 animate-scale-in items-center gap-1 rounded-sm bg-raised pr-0.5 pl-2 text-xs font-medium text-fg">
          {t(`scopes.${scope}`)}
          <button
            type="button"
            aria-label={t('clearScope')}
            onClick={onClearScope}
            className="flex size-5 items-center justify-center rounded-xs text-fg-muted hover:bg-hover hover:text-fg"
          >
            <X strokeWidth={1.75} className="size-3" />
          </button>
        </span>
      ) : null}
      <Command.Input
        autoFocus
        value={value}
        onValueChange={onValueChange}
        placeholder={
          mode === 'new-chat'
            ? t('placeholderNewChat')
            : mode === 'new-tab' && !scope
              ? t('placeholderNewTab')
              : scope
                ? t('placeholderScoped', {
                    scope: t(`scopes.${scope}`).toLocaleLowerCase(i18n.language),
                  })
                : t('placeholder')
        }
        className="h-full min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted"
      />
      {narrow ? (
        <RDialog.Close asChild>
          <Button variant="ghost" className="-mr-2">
            {t('common:actions.cancel')}
          </Button>
        </RDialog.Close>
      ) : (
        <Kbd keys={['esc']} />
      )}
    </div>
  );
}

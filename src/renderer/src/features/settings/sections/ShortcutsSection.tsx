import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Shortcut } from '@/domain';
import { Button, ComingSoon, ConfirmDialog, SearchInput, toast } from '@/design-system/primitives';
import { MascotLoader } from '@/design-system/mascots';
import { useSettingsSearch } from '../lib/search-context';
import { filterShortcuts } from '../lib/shortcuts';
import { resetShortcuts, setShortcut, useShortcuts } from '../lib/use-shortcuts';
import { ShortcutRow } from '../shortcuts/ShortcutRow';

/** Every group of the catalogue (`settings.shortcuts`), in the order the app uses them. */
const GROUPS: Shortcut['group'][] = ['general', 'navigation', 'chat', 'code', 'global'];

/** Searchable, rebindable keyboard shortcuts grouped like the app. */
export function ShortcutsSection() {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const { status, shortcuts: all, overridden, error, retry } = useShortcuts();
  const [localQuery, setLocalQuery] = useState('');
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const searching = search.matches !== null;
  const query = searching ? search.query : localQuery;

  const label = (s: Shortcut) => t(`shortcutLabels.${s.id}`, { defaultValue: s.label });
  const visible = filterShortcuts(all, query, label);

  if (status === 'unavailable') return <ComingSoon />;
  if (status === 'error') return <ComingSoon errorKey={error ?? 'core.internal'} onRetry={retry} />;
  if (status !== 'ready') return <MascotLoader variant="inline" className="py-6" />;

  const assign = (id: string, keys: string[], unbind?: string) =>
    void setShortcut(id, keys, unbind).catch(() => undefined);
  const resetOne = (id: string) => void setShortcut(id, null).catch(() => undefined);

  return (
    <div className="flex flex-col gap-5">
      {searching ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            value={localQuery}
            onValueChange={setLocalQuery}
            placeholder={t('shortcuts.search')}
            aria-label={t('shortcuts.search')}
            clearLabel={t('common:actions.clear')}
            containerClassName="min-w-48 flex-1"
          />
          <Button
            variant="ghost"
            icon={<RotateCcw strokeWidth={1.75} className="size-4" />}
            disabled={overridden.size === 0}
            onClick={() => setConfirmReset(true)}
          >
            {t('shortcuts.resetAll')}
          </Button>
        </div>
      )}
      {visible.length === 0 ? (
        <p className="py-6 text-center text-sm text-fg-muted">{t('shortcuts.empty')}</p>
      ) : null}
      {GROUPS.map((group) => {
        const rows = visible.filter((s) => s.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} className="flex flex-col gap-2">
            <h3 className="px-1 text-xs font-medium text-fg-muted">
              {t(`shortcutGroups.${group}`)}
            </h3>
            <div className="flex flex-col rounded-lg border border-line bg-surface px-4 [&>*+*]:border-t [&>*+*]:border-line">
              {rows.map((shortcut) => (
                <ShortcutRow
                  key={shortcut.id}
                  shortcut={shortcut}
                  label={label(shortcut)}
                  query={query}
                  all={all}
                  recording={recordingId === shortcut.id}
                  overridden={overridden.has(shortcut.id)}
                  onRecord={(on) => setRecordingId(on ? shortcut.id : null)}
                  onAssign={(keys, unbind) => assign(shortcut.id, keys, unbind)}
                  onReset={() => resetOne(shortcut.id)}
                  conflictLabel={label}
                />
              ))}
            </div>
          </section>
        );
      })}
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={t('shortcuts.resetTitle')}
        description={t('shortcuts.resetDescription')}
        confirmLabel={t('shortcuts.resetAll')}
        cancelLabel={t('common:actions.cancel')}
        tone="neutral"
        onConfirm={() => {
          void resetShortcuts().then(
            () => toast({ title: t('toasts.shortcutsReset'), tone: 'success' }),
            () => undefined,
          );
        }}
      />
    </div>
  );
}

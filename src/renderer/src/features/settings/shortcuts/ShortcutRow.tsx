import { RotateCcw, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Shortcut } from '@/domain';
import { Button, IconButton, Kbd } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { platform } from '@/shared/lib/platform';
import { findConflict, keysFromEvent } from '../lib/shortcuts';
import type { ShortcutView } from '../lib/use-shortcuts';
import { Highlight } from '../components/Highlight';

export interface ShortcutRowProps {
  shortcut: ShortcutView;
  label: string;
  query: string;
  /** Every shortcut with overrides applied, for conflict checks. */
  all: Shortcut[];
  recording: boolean;
  overridden: boolean;
  onRecord: (recording: boolean) => void;
  /** Bind keys; `unbind` is the id of a conflicting shortcut to clear. */
  onAssign: (keys: string[], unbind?: string) => void;
  onReset: () => void;
  conflictLabel: (shortcut: Shortcut) => string;
}

/** Action → keys. Click the keys to record a new combination; conflicts ask before replacing. */
export function ShortcutRow({
  shortcut,
  label,
  query,
  all,
  recording,
  overridden,
  onRecord,
  onAssign,
  onReset,
  conflictLabel,
}: ShortcutRowProps) {
  const { t } = useTranslation('settings');
  const [pending, setPending] = useState<{ keys: string[]; conflict: Shortcut } | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey) {
        onRecord(false);
        return;
      }
      const keys = keysFromEvent(event, platform);
      if (!keys) return;
      const conflict = findConflict(all, shortcut.id, keys);
      onRecord(false);
      if (conflict) setPending({ keys, conflict });
      else onAssign(keys);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, all, shortcut.id, onRecord, onAssign]);

  return (
    <div className="flex flex-col py-1.5">
      <div className="flex min-h-9 items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-sm text-fg">
          <Highlight text={label} query={query} />
        </span>
        {overridden && !recording ? (
          <IconButton size="sm" label={t('shortcuts.resetOne')} onClick={onReset}>
            <RotateCcw strokeWidth={1.75} />
          </IconButton>
        ) : null}
        <button
          type="button"
          aria-pressed={recording}
          onClick={() => {
            setPending(null);
            onRecord(!recording);
          }}
          className={cn(
            'flex h-control-md min-w-24 items-center justify-end rounded-md border px-2 transition-colors duration-(--duration-fast)',
            recording
              ? 'animate-pulse-soft border-info-line bg-info-soft text-info'
              : 'border-transparent hover:border-line hover:bg-hover',
          )}
        >
          <span className="sr-only">{t('shortcuts.rebind', { action: label })}: </span>
          {recording ? (
            <span className="text-xs">{t('shortcuts.recording')}</span>
          ) : shortcut.keys.length ? (
            <Kbd keys={shortcut.keys} />
          ) : (
            <span className="text-xs text-fg-faint">{t('shortcuts.unassigned')}</span>
          )}
        </button>
      </div>
      {shortcut.problem === 'taken' && !pending ? (
        <p className="mb-1 flex items-center gap-2 rounded-md bg-warning-soft px-2.5 py-1.5 text-xs text-warning">
          <TriangleAlert strokeWidth={1.75} className="size-3.5 shrink-0" />
          {t('shortcuts.taken')}
        </p>
      ) : null}
      {pending ? (
        <div className="mb-1 flex items-center gap-2 rounded-md bg-warning-soft px-2.5 py-1.5 text-xs text-warning">
          <TriangleAlert strokeWidth={1.75} className="size-3.5 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <Kbd keys={pending.keys} />
            {t('shortcuts.conflict', { action: conflictLabel(pending.conflict) })}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setPending(null)}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              onAssign(pending.keys, pending.conflict.id);
              setPending(null);
            }}
          >
            {t('shortcuts.replace')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

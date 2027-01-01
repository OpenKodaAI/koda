import { useMemo } from 'react';
import type { Shortcut } from '@/domain';
import { runCommand, useQuery, type OutputOf } from '@/services';
import { platform as currentPlatform, type Platform } from '@/shared/lib/platform';

type CoreShortcut = OutputOf<'settings.shortcuts'>[number];

/** `problem`: this computer refused the keys of a global shortcut. */
export type ShortcutView = Shortcut & Pick<CoreShortcut, 'problem'>;

const INPUT = {};

/** A `settings.shortcuts` row as the screen shows it: effective keys for this platform. */
export function shortcutView(
  row: CoreShortcut,
  platform: Platform = currentPlatform,
): ShortcutView {
  const defaults = platform === 'mac' ? row.defaultKeys.mac : row.defaultKeys.other;
  return {
    id: row.id,
    group: row.group,
    labelKey: row.labelKey,
    defaultKeys: { mac: [...row.defaultKeys.mac], other: [...row.defaultKeys.other] },
    context: row.context,
    scope: row.scope,
    keys: [...(row.keys ?? defaults)],
    label: row.id,
    ...(row.problem ? { problem: row.problem } : {}),
  };
}

export interface ShortcutsState {
  status: 'loading' | 'ready' | 'error' | 'unavailable';
  shortcuts: ShortcutView[];
  /** Ids with a user override (`keys` not `null`), for the per-row reset. */
  overridden: ReadonlySet<string>;
  /** Message key of the failure (`status === 'error'`). */
  error: string | undefined;
  retry: () => void;
}

/** The catalogue merged with this device's overrides (`settings.shortcuts`, L26 §5.4). */
export function useShortcuts(): ShortcutsState {
  const query = useQuery('settings.shortcuts', INPUT);
  return useMemo(() => {
    const rows = query.data ?? [];
    return {
      status: query.status,
      shortcuts: rows.map((row) => shortcutView(row)),
      overridden: new Set(rows.filter((row) => row.keys !== null).map((row) => row.id)),
      error: query.error?.messageRef.key,
      retry: () => void query.refetch(),
    };
  }, [query]);
}

function patchRows(previous: unknown, changes: Readonly<Record<string, string[] | null>>): unknown {
  if (!Array.isArray(previous)) return previous;
  return (previous as CoreShortcut[]).map((row) =>
    Object.hasOwn(changes, row.id) ? { ...row, keys: changes[row.id] ?? null } : row,
  );
}

/**
 * Binds `keys` to a shortcut (`settings.setShortcut`); `replace` names the conflicting shortcut
 * the user agreed to unassign (`replace: true`). `null` puts the default back.
 */
export function setShortcut(id: string, keys: string[] | null, replace?: string): Promise<unknown> {
  const changes: Record<string, string[] | null> = { [id]: keys };
  if (replace) changes[replace] = [];
  return runCommand(
    'settings.setShortcut',
    { id, keys, ...(replace ? { replace: true } : {}) },
    {
      optimistic: () => [
        { path: 'settings.shortcuts', input: INPUT, update: (prev) => patchRows(prev, changes) },
      ],
    },
  );
}

/** Reset all = `settings.reset({ keys: ['shortcuts.overrides'] })` (L26 §5.4). */
export function resetShortcuts(): Promise<unknown> {
  return runCommand(
    'settings.reset',
    { keys: ['shortcuts.overrides'] },
    {
      optimistic: (cache) => {
        const rows = cache.get('settings.shortcuts', INPUT);
        if (!Array.isArray(rows)) return [];
        const changes = Object.fromEntries((rows as CoreShortcut[]).map((row) => [row.id, null]));
        return [
          {
            path: 'settings.shortcuts',
            input: INPUT,
            update: (prev) => patchRows(prev, changes),
          },
        ];
      },
    },
  );
}

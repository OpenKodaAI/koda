import { getDataLayer, runCommand, type OutputOf } from '@/services';
import type { SettingsWriter, SettingValues } from '@/shared/preferences';

type DataLayerHandle = ReturnType<typeof getDataLayer>;

/** `settings.all` as the Core returns it (L26 §3). */
export type SettingsAll = OutputOf<'settings.all'>;

export function flattenSettings(all: SettingsAll): SettingValues {
  return { ...(all.workspace as object), ...(all.device as object) };
}

const INPUT = {};

/** `settings.all` with `key` set to `value`, in whichever scope holds the key. */
export function withSetting(all: unknown, key: string, value: unknown): unknown {
  if (typeof all !== 'object' || all === null) return all;
  const record = all as { workspace?: Record<string, unknown>; device?: Record<string, unknown> };
  const scope = record.device && key in record.device ? 'device' : 'workspace';
  return { ...record, [scope]: { ...record[scope], [key]: value } };
}

/** The ready value of `settings.all` in the window's cache, if any. */
export function cachedSettings(layer: DataLayerHandle = getDataLayer()): SettingValues | undefined {
  const entry = layer.cache.entry('settings.all', INPUT);
  return entry.status === 'ready' && entry.data !== undefined
    ? flattenSettings(entry.data as SettingsAll)
    : undefined;
}

/**
 * Keeps `apply` fed with `settings.all` (L30 §5.9 rows 21 and 32: the stores are projections of
 * it). Holds a cache subscription, so the entry is fetched, refetched on `settings` feed items
 * and rolled back with failed writes; returns the unsubscribe.
 */
export function watchSettings(
  apply: (values: SettingValues) => void,
  layer: DataLayerHandle = getDataLayer(),
): () => void {
  const push = () => {
    const values = cachedSettings(layer);
    if (values) apply(values);
  };
  const stop = layer.cache.subscribe('settings.all', INPUT, push);
  push();
  return stop;
}

/**
 * Writes settings through `settings.set` (L30 §5.4 rule 7), one command per key with an
 * optimistic patch of `settings.all`. Resolves when every write settled; rejects with the first
 * failure (the data layer already rolled the cache back and showed the toast).
 */
export async function writeSettings(changes: Readonly<Record<string, unknown>>): Promise<void> {
  const writes = Object.entries(changes).map(([key, value]) =>
    runCommand(
      'settings.set',
      { key, value: value as never },
      {
        optimistic: () => [
          { path: 'settings.all', input: INPUT, update: (prev) => withSetting(prev, key, value) },
        ],
      },
    ),
  );
  const results = await Promise.allSettled(writes);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

/** `settings.reset` for the given keys; the feed brings the defaults back into the projection. */
export async function resetSettings(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  await runCommand('settings.reset', { keys: [...keys] });
}

/** The writer the settings projections use in the app (L30 §5.4 rule 7). */
export const coreSettingsWriter: SettingsWriter = { write: writeSettings, reset: resetSettings };

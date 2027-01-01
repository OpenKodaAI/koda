/** Narrowing helpers for setting values from the Core (the renderer carries no Zod, L30 §5.11). */
export const pickValue = {
  oneOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
    return typeof value === 'string' && (options as readonly string[]).includes(value)
      ? (value as T)
      : undefined;
  },
  bool(value: unknown): boolean | undefined {
    return typeof value === 'boolean' ? value : undefined;
  },
  num(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  },
  str(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
  },
};

/** Drops `undefined` entries, so a value the Core does not send leaves the store's value alone. */
export function defined<T extends object>(values: {
  [K in keyof T]: T[K] | undefined;
}): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Every setting the caller sees, keyed by registry key (`settings.all` device ∪ workspace). */
export type SettingValues = Readonly<Record<string, unknown>>;

/**
 * Where a settings projection sends its writes (L30 §5.4 rule 7). The app connects it to
 * `settings.set` / `settings.reset` at start-up; shared code cannot reach the services layer.
 */
export interface SettingsWriter {
  write(changes: Readonly<Record<string, unknown>>): Promise<void>;
  reset(keys: readonly string[]): Promise<void>;
}

/** Until the app connects a writer, writes only change the in-memory value (tests, galleries). */
export const localOnlyWriter: SettingsWriter = {
  write: () => Promise.resolve(),
  reset: () => Promise.resolve(),
};

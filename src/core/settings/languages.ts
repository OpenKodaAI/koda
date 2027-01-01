import { LocaleSchema, type Locale } from '@koda/contracts/entities/settings';
import type { Db, KernelMeta } from '../db';
import type { Clock } from '../kernel';
import { FIRST_RUN_LOCALE_META, SYSTEM_LOCALE_META } from './bootstrap';
import { createSettingsStore } from './store';

/**
 * The two languages, for a module that needs them at once (L26 §5.5). A row exists only for what a
 * person changed. Both defaults come from the computer, and the first read of the settings writes
 * down what they are.
 */
export interface Languages {
  /** Of the app on this computer. A phone has its own. */
  app(): Locale;
  /** In which agents answer. */
  agents(): Locale;
}

export function createLanguages(deps: { db: Db; clock: Clock; meta: KernelMeta }): Languages {
  const store = createSettingsStore({ db: deps.db, clock: deps.clock });
  const first = (...values: readonly unknown[]): Locale => {
    for (const value of values) {
      const parsed = LocaleSchema.safeParse(value);
      if (parsed.success) return parsed.data;
    }
    return 'en';
  };
  return {
    app: () => first(store.device('local-desktop', 'locale'), deps.meta.get(SYSTEM_LOCALE_META)),
    agents: () => first(store.workspace('agentLocale'), deps.meta.get(FIRST_RUN_LOCALE_META)),
  };
}

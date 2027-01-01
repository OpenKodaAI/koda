import { MAIN_STRINGS_EN, MAIN_STRINGS_PT_BR } from './strings-table';

export type { MainStringKey } from './strings-table';

/**
 * Strings main shows (see `strings-table.ts`); an unknown key is shown as the key. A key with
 * `_one` and `_other` in the table is chosen by `params.count`.
 */
export interface MainStrings {
  readonly locale: 'en' | 'pt-BR';
  t(key: string, params?: Record<string, string | number>): string;
}

/** `locale` is `app.getLocale()`; Portuguese of any region uses pt-BR. */
export function mainStrings(locale: string): MainStrings {
  const pt = locale.toLowerCase().startsWith('pt');
  const table: Record<string, string> = pt ? MAIN_STRINGS_PT_BR : MAIN_STRINGS_EN;
  return {
    locale: pt ? 'pt-BR' : 'en',
    t(key, params = {}) {
      const plural = `${key}_${Number(params['count']) === 1 ? 'one' : 'other'}`;
      const text = table[Object.hasOwn(table, plural) ? plural : key] ?? key;
      return text.replace(/\{(\w+)\}/g, (match, name: string) =>
        Object.hasOwn(params, name) ? String(params[name]) : match,
      );
    },
  };
}

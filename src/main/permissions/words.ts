import en from '../../renderer/src/app/permission-guide/i18n/en.json' with { type: 'json' };
import ptBR from '../../renderer/src/app/permission-guide/i18n/pt-BR.json' with { type: 'json' };
import type { PaneName } from './panes';

/** The words of the guide. The preview of its page in the browser reads the same files. */
export type GuideWords = Omit<typeof en, 'pane'> & { pane: Record<PaneName, string | null> };

const WORDS: Record<'en' | 'pt-BR', GuideWords> = { en, 'pt-BR': ptBR };

export const guideWords = (locale: 'en' | 'pt-BR'): GuideWords => WORDS[locale];

export const fill = (text: string, params: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );

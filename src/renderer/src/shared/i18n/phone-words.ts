import type { Locale } from '@/domain';

/**
 * "This computer" is the one that runs Koda. A phone shows the same screens, and there the words name
 * another machine, so the texts say "your computer" (R5618). They are changed once, before anything
 * is shown, and never with a name or a message of a person in them.
 */

type Words = [found: RegExp, said: string][];

const WORDS: Record<Locale, Words> = {
  en: [
    // "This computer session" is a session of the computer use.
    [/\bThis computer\b(?! session)/g, 'Your computer'],
    [/\bthis computer\b(?! session)/g, 'your computer'],
  ],
  // The article joins the word before it.
  'pt-BR': [
    [/\b([Nn]|[Dd])este computador\b/g, '$1o seu computador'],
    [/\bpor este computador\b/g, 'pelo seu computador'],
    [/\ba este computador\b/g, 'ao seu computador'],
    [/\bEste computador\b/g, 'Seu computador'],
    [/\beste computador\b/g, 'o seu computador'],
  ],
};

export function phoneWords<T>(texts: T, locale: Locale): T {
  const change = (value: unknown): unknown => {
    if (typeof value === 'string')
      return WORDS[locale].reduce((text, [found, said]) => text.replace(found, said), value);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, change(child)]));
  };
  return change(texts) as T;
}

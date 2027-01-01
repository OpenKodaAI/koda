import i18next, { type Resource } from 'i18next';
import { initReactI18next } from 'react-i18next';
import type { Locale } from '@/domain';
import errorsEn from './errors/en.json';
import errorsPtBR from './errors/pt-BR.json';
import en from './locales/en.json';
import ptBR from './locales/pt-BR.json';
import { phoneWords } from './phone-words';

export const locales: { id: Locale; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'pt-BR', label: 'Português (Brasil)' },
];

type Words = Record<string, unknown>;
/** English is always there. The other language can come later (`setLocale`). */
export type LocaleBundle = { en: Words } & Partial<Record<Locale, Words>>;
/** The words of every feature in one language. Undefined: they are there already. */
export type LoadWords = (locale: Locale) => Promise<Record<string, Words>> | undefined;

export const i18n = i18next.createInstance();
/** Stands for a value that a text needs and nobody gave. */
export const MISSING = '…';

let loadWords: LoadWords = () => undefined;
let onPhone = false;
let wanted: Locale = 'en';

interface StartOptions {
  /** The app of a phone names the computer that runs Koda in other words. */
  phone?: boolean;
  load?: LoadWords;
}

const sayFor = <T>(locale: Locale, words: T): T => (onPhone ? phoneWords(words, locale) : words);

/**
 * Starts i18n with the shared `common` and `errors` namespaces plus one namespace per feature.
 * Features read their own strings with `useTranslation('<feature id>')`; a `KodaError` message key
 * (its code, L00 §4.5) is read from `errors`. `load` brings the words that are not in the bundles;
 * wait for `setLocale` before the first paint where they are needed.
 */
export function initI18n(
  featureBundles: Record<string, LocaleBundle>,
  locale: Locale,
  { phone = false, load = () => undefined }: StartOptions = {},
): void {
  loadWords = load;
  onPhone = phone;
  wanted = locale;
  const resources: Resource = {
    en: sayFor('en', { common: en, errors: errorsEn }),
    'pt-BR': sayFor('pt-BR', { common: ptBR, errors: errorsPtBR }),
  };
  for (const [namespace, bundle] of Object.entries(featureBundles)) {
    resources['en']![namespace] = sayFor('en', bundle.en);
    if (bundle['pt-BR']) resources['pt-BR']![namespace] = sayFor('pt-BR', bundle['pt-BR']);
  }

  void i18n.use(initReactI18next).init({
    resources,
    lng: locale,
    fallbackLng: 'en',
    defaultNS: 'common',
    interpolation: { escapeValue: false },
    returnNull: false,
    // A value that nobody gave leaves a gap that a person can read, never the name of a variable.
    missingInterpolationHandler: () => MISSING,
  });
}

/**
 * Shows another language, once its words are there. Without them it shows English words, and the
 * next call tries again.
 */
export async function setLocale(locale: Locale): Promise<void> {
  wanted = locale;
  const words = await loadWords(locale)?.catch(() => undefined);
  // The person chose another one while this one loaded.
  if (wanted !== locale) return;
  for (const [namespace, bundle] of Object.entries(words ?? {}))
    i18n.addResourceBundle(locale, namespace, sayFor(locale, bundle));
  await i18n.changeLanguage(locale);
}

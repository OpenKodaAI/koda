import { safeRoute } from '../route';

/**
 * The notification of a push (L24 §5.10): a key and the name of the agent, never the content. What
 * comes out of the push service is checked, and what does not read says only that Koda needs you.
 */
export interface Notice {
  title: string;
  /** One notification for each item. */
  tag: string;
  href: string;
}

export type NoticeLocale = 'en' | 'pt-BR';
/** The texts of the app that both the page and this worker have. */
export type NoticeWords = Record<string, unknown> & { pwa: { needs_you: string } };

export const localeOf = (value: unknown, fallback: string): NoticeLocale =>
  value === 'en' || value === 'pt-BR' ? value : fallback.startsWith('pt') ? 'pt-BR' : 'en';

function lookUp(words: NoticeWords, key: string): string | undefined {
  let node: unknown = words;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** The text, or nothing when the push does not have all that it names. */
function fill(text: string | undefined, params: Record<string, unknown>): string | undefined {
  const known = text
    // The name of a thing at the end of a text, behind a colon, can be left out.
    ?.replace(/:\s*\{\{(\w+)\}\}$/, (end, name: string) => (name in params ? end : ''))
    .replace(/\{\{(\w+)\}\}/g, (whole, name: string) => {
      const value = params[name];
      return typeof value === 'string' || typeof value === 'number' ? String(value) : whole;
    });
  return known?.includes('{{') ? undefined : known;
}

/**
 * The push has at most the name of the agent, so a request says what kind of thing is asked
 * (`inbox.decision.run_any`, L25 §5.2.2) and never which.
 */
const wordsOf = (words: NoticeWords, key: string, params: Record<string, unknown>) =>
  fill(lookUp(words, key), params) ?? fill(lookUp(words, `${key}_any`), params);

export function noticeOf(data: unknown, words: NoticeWords): Notice {
  const { itemId, titleKey, titleParams, href } = (
    typeof data === 'object' && data !== null ? data : {}
  ) as Record<string, unknown>;
  const params = typeof titleParams === 'object' && titleParams !== null ? titleParams : {};
  const title =
    typeof titleKey === 'string'
      ? wordsOf(words, titleKey, params as Record<string, unknown>)
      : undefined;
  return {
    title: title ?? words.pwa.needs_you,
    tag: typeof itemId === 'string' ? itemId : 'koda',
    href: safeRoute(href),
  };
}

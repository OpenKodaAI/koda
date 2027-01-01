import enErrors from '../../renderer/src/shared/i18n/errors/en.json';
import ptErrors from '../../renderer/src/shared/i18n/errors/pt-BR.json';
import en from '../../renderer/src/shared/i18n/locales/en.json';
import pt from '../../renderer/src/shared/i18n/locales/pt-BR.json';
import type { MainStrings } from '../strings';

const VARIABLE = /\{\{(\w+)\}\}/g;

type Params = Record<string, string | number>;

const LOCALES: Record<MainStrings['locale'], readonly unknown[]> = {
  en: [en, enErrors],
  'pt-BR': [pt, ptErrors],
};

function lookup(tree: unknown, key: string): string | undefined {
  let node = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/**
 * The words of a notification, as the inbox shows them (L25 §5.9). A notification can carry any
 * key an inbox item can, an error code included, so main reads the renderer's files. An unknown
 * key has no text: a key is never shown to a person.
 */
export function noticeText(strings: MainStrings, key: string, params: Params = {}) {
  const known = strings.t(key, params);
  if (known !== key) return known;
  const find = (name: string) =>
    LOCALES[strings.locale].map((tree) => lookup(tree, name)).find((text) => text !== undefined);
  // As in the renderer: the text that names somebody needs all of its values.
  const named = find(`named.${key}`);
  const knows = [...(named ?? '').matchAll(VARIABLE)].every(([, name = '']) =>
    Object.hasOwn(params, name),
  );
  return (knows ? (named ?? find(key)) : find(key))?.replace(VARIABLE, (_, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : '…',
  );
}

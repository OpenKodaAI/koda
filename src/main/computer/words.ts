import * as z from 'zod';
import enChat from '../../renderer/src/features/chat/i18n/en.json';
import ptChat from '../../renderer/src/features/chat/i18n/pt-BR.json';
import { noticeText } from '../notify/texts';
import type { MainStrings } from '../strings';

const CHAT = { en: enChat, 'pt-BR': ptChat };

/** What the panel asks for. An approval holds a message key for each of its rows. */
export const WordsRequestSchema = z
  .array(
    z.strictObject({
      key: z.string().min(1).max(200),
      params: z.record(z.string().max(40), z.string().max(2_000)).optional(),
    }),
  )
  .max(100);

/** A dot can be part of a name (`pending.approval.memory.write`), so longer names come first. */
function lookup(node: unknown, path: string): string | undefined {
  if (typeof node !== 'object' || node === null) return undefined;
  if (Object.hasOwn(node, path)) {
    const value = (node as Record<string, unknown>)[path];
    if (typeof value === 'string') return value;
  }
  for (let dot = path.lastIndexOf('.'); dot > 0; dot = path.lastIndexOf('.', dot - 1)) {
    const head = path.slice(0, dot);
    if (!Object.hasOwn(node, head)) continue;
    const found = lookup((node as Record<string, unknown>)[head], path.slice(dot + 1));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The words of the renderer for the sign and the panel. Null for a key nobody knows. */
export function computerText(
  strings: MainStrings,
  key: string,
  params: Record<string, string> = {},
): string | null {
  const known = noticeText(strings, key, params);
  if (known !== undefined) return known;
  const text = lookup(CHAT[strings.locale], key);
  return (
    text?.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
      Object.hasOwn(params, name) ? (params[name] ?? match) : match,
    ) ?? null
  );
}

const MAC_KEYS: Record<string, string> = {
  Alt: 'Option',
  CommandOrControl: 'Command',
  Meta: 'Command',
};

/** An accelerator as a person reads it. */
export function shownKeys(accelerator: string, platform: string): string {
  const names = accelerator.split('+');
  return names
    .map((name) =>
      platform === 'darwin'
        ? (MAC_KEYS[name] ?? name)
        : name === 'CommandOrControl'
          ? 'Control'
          : name,
    )
    .join(' + ');
}

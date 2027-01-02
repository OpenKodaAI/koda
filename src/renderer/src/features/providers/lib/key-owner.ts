import type { ProviderBrand } from '@/domain';

/** What a pasted text turned out to be: a key of someone, a key of anybody, an address, or nothing. */
export interface PastedSecret {
  kind: 'key' | 'address' | 'none';
  text: string;
  /** Whose key it is; absent for one that could be anybody's. */
  brand?: ProviderBrand;
}

/** Starts that only one vendor's keys have. The longer ones come first. */
const STARTS: readonly (readonly [string, ProviderBrand])[] = [
  ['sk-ant-', 'anthropic'],
  ['sk-or-', 'openrouter'],
  ['sk-proj-', 'openai'],
  ['sk-svcacct-', 'openai'],
  ['sk-cp-', 'minimax'],
  ['AIza', 'google'],
  ['AQ.', 'google'],
  ['xai-', 'xai'],
];

const ownerOf = (text: string) => STARTS.find(([start]) => text.startsWith(start))?.[1];

/**
 * Reads what a person pasted, which may bring more than the key: quotes, a line break or the name
 * of the variable it came from (`OPENAI_API_KEY="sk-proj-…"`). The text stays with the caller.
 */
export function readPasted(raw: string): PastedSecret {
  const trimmed = raw.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) return { kind: 'address', text: trimmed };
  const parts = trimmed.split(/[\s"'`=;,]+/).filter(Boolean);
  const own = parts.find((part) => ownerOf(part));
  const text = own ?? trimmed;
  if (text.length < 8 || /\s/.test(text)) return { kind: 'none', text };
  const brand = ownerOf(text);
  return brand ? { kind: 'key', text, brand } : { kind: 'key', text };
}

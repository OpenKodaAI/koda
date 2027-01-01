import { fromBase64Url } from './bytes';

/** What the address of a code says (L24 §5.4). The fragment never reaches a server. */
export interface PairingCode {
  token: string;
  coreKey: Uint8Array;
}

const TOKEN = /^[\w-]{43}$/;

/** Undefined when the address has no code. A code of another version is `unreadable`. */
export function readPairingCode(fragment: string): PairingCode | 'unreadable' | undefined {
  const parts = new URLSearchParams(fragment.replace(/^#/, ''));
  const token = parts.get('t');
  const coreKey = fromBase64Url(parts.get('k') ?? '');
  if (token === null && !parts.has('v')) return undefined;
  if (parts.get('v') !== '1' || !TOKEN.test(token ?? '') || coreKey?.length !== 32)
    return 'unreadable';
  return { token: token ?? '', coreKey };
}

/** The same from the whole address, for a code that somebody typed or scanned in the app. */
export function codeOfAddress(text: string, origin: string): PairingCode | 'unreadable' {
  const url = URL.parse(text.trim());
  if (url?.href.split('#')[0] !== new URL('pair', `${origin.replace(/\/$/, '')}/`).href)
    return 'unreadable';
  return readPairingCode(url.hash) ?? 'unreadable';
}

/**
 * Text of a device on the card that the person reads (L24 §3.4). An address can hold a name, a
 * password and a token. Those parts are taken out, a mark stands where they were, and the caller
 * learns which kinds they were. The rest is the text as it came: a reader that writes the address
 * anew could show another host than the one that the call uses (R4789).
 */

export type HiddenPart = 'user' | 'password' | 'query' | 'fragment' | 'secret';
const MARK = '[…]';

/** The length of the scheme has a limit, so a long text without an address costs one pass. */
const WHOLE = /^\s*[a-z][a-z0-9+.-]{0,30}:\/\//i;
const WITHIN = /[a-z][a-z0-9+.-]{0,30}:\/\/\S*/gi;
const PARTS = /^(\s*[^:]+:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/s;
/** A name, a number, or an IPv6 address in brackets, and a port. */
const HOST = /^(\[[0-9a-f:.]+\]|[^\s:@[\]]*)(:\d*)?$/i;

function address(text: string, hidden: (part: HiddenPart) => void): string {
  const [, scheme = '', authority = '', path = '', query = '', fragment = ''] =
    PARTS.exec(text) ?? [];
  /** What stands before the host. Some readers end the host at a backslash, so each piece is read. */
  const user = (name: string) => {
    if (name === '') return '';
    hidden('user');
    if (name.includes(':')) hidden('password');
    return MARK;
  };
  const host = authority
    .split('\\')
    .map((piece) => {
      const at = piece.lastIndexOf('@');
      if (at !== -1) return `${user(piece.slice(0, at))}@${piece.slice(at + 1)}`;
      return HOST.test(piece) ? piece : user(piece);
    })
    .join('\\');
  const without = (part: string, kind: HiddenPart) => {
    if (part.length < 2) return part;
    hidden(kind);
    return part.slice(0, 1) + MARK;
  };
  return scheme + host + path + without(query, 'query') + without(fragment, 'fragment');
}

export function withoutSecrets(text: string, hidden: (part: HiddenPart) => void): string {
  if (WHOLE.test(text)) return address(text, hidden);
  return text.replace(WITHIN, (found) => address(found, hidden));
}

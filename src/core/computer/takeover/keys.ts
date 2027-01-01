/** The codes that Chromium needs for a key that writes nothing. */
const CODES: Readonly<Record<string, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Escape: 27,
  ' ': 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
  Meta: 91,
};

export function keyCode(key: string): number {
  if (Object.hasOwn(CODES, key)) return CODES[key] ?? 0;
  const f = /^F(\d{1,2})$/.exec(key);
  if (f) return 111 + Number(f[1]);
  return /^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0;
}

/** Bits of the protocol of the browser. */
const BITS = { alt: 1, control: 2, meta: 4, shift: 8 } as const;

export const modifierBits = (names: readonly (keyof typeof BITS)[]): number =>
  names.reduce((bits, name) => bits | BITS[name], 0);

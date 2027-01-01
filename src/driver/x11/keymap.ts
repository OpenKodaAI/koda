/** Which key makes a character on this keyboard, and which keys nobody uses. */

export interface Keymap {
  /** The key of a symbol in the first layout. */
  find(symbol: number): { keycode: number; shift: boolean } | undefined;
  readonly spare: readonly number[];
}

/** The symbol of a character (keysymdef.h): Latin-1 is itself, the rest has a prefix. */
export function symbolOf(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  const latin = (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff);
  return latin ? code : 0x0100_0000 + code;
}

/** Both levels of both layouts, so that it stands in whatever layout is chosen. */
export const spareSymbols = (symbol: number, shifted = symbol): number[] => [
  symbol,
  shifted,
  symbol,
  shifted,
];

/**
 * The capital of a small letter of Latin-1. With the caps lock on a program makes such a letter a
 * capital, unless its key has both and shift is down. The server knows no such pair outside Latin-1.
 */
export function capitalOf(symbol: number): number | undefined {
  const capital = symbol <= 0xff ? String.fromCharCode(symbol).toUpperCase() : '';
  const code = capital.length === 1 ? capital.charCodeAt(0) : symbol;
  return code <= 0xff && code !== symbol ? code : undefined;
}

/**
 * A driver that was killed left the symbol of `spareSymbols` behind. No layout names one
 * character above ASCII four times on a key, so that key is free again. A pair for the caps lock
 * looks like a key of the person and stays one.
 */
function left(symbols: readonly number[]): boolean {
  const [first = 0] = symbols;
  return (
    first >= 0xa0 &&
    (first <= 0xff || first >= 0x0100_0000) &&
    symbols.length >= 4 &&
    symbols.slice(0, 4).every((symbol) => symbol === first)
  );
}

export function readKeymap(first: number, perKey: number, symbols: readonly number[]): Keymap {
  const keys = new Map<number, { keycode: number; shift: boolean }>();
  const spare: number[] = [];
  const used: number[] = [];
  for (let i = 0; i * perKey < symbols.length; i += 1) {
    const keycode = first + i;
    const own = symbols.slice(i * perKey, (i + 1) * perKey);
    if (own.every((symbol) => symbol === 0)) {
      spare.push(keycode);
      continue;
    }
    if (left(own)) {
      used.push(keycode);
      continue;
    }
    for (const [level, symbol] of own.slice(0, 2).entries())
      if (symbol !== 0 && !keys.has(symbol)) keys.set(symbol, { keycode, shift: level === 1 });
  }
  return { find: (symbol) => keys.get(symbol), spare: [...spare.reverse(), ...used] };
}

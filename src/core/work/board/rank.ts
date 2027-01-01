/**
 * Fractional ranks (L17 §5.8, §8): text that SQLite compares byte by byte. The first eight digits
 * count in steps, so putting a task first or last never makes a rank longer; only an insert between
 * two close neighbours adds digits after them.
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const HEAD = 8;
const SPAN = BASE ** HEAD;
const STEP = 65_536;
const MIDDLE = Math.floor(SPAN / 2);
/** A state whose rank would be longer is spread out again. */
export const RANK_MAX = 32;

function encode(value: number): string {
  let rest = value;
  let out = '';
  for (let i = 0; i < HEAD; i += 1) {
    out = DIGITS.charAt(rest % BASE) + out;
    rest = Math.floor(rest / BASE);
  }
  return out;
}

const digit = (text: string, at: number): number => DIGITS.indexOf(text.charAt(at));
const headOf = (rank: string): number =>
  [...rank.slice(0, HEAD)].reduce((sum, char) => sum * BASE + DIGITS.indexOf(char), 0);

/** Text strictly between `a` and `b`, where `a < b` and neither ends in the lowest digit. */
function midpoint(a: string, b: string | undefined): string {
  if (b !== undefined) {
    let shared = 0;
    while (shared < b.length && (a.charAt(shared) || '0') === b.charAt(shared)) shared += 1;
    if (shared > 0) return b.slice(0, shared) + midpoint(a.slice(shared), b.slice(shared));
  }
  const low = a === '' ? 0 : digit(a, 0);
  const high = b === undefined ? BASE : digit(b, 0);
  if (high - low > 1) return DIGITS.charAt(Math.floor((low + high) / 2));
  if (b !== undefined && b.length > 1) return b.charAt(0);
  return DIGITS.charAt(low) + midpoint(a.slice(1), undefined);
}

/**
 * A rank between two neighbours; null stands for the end of the list. `undefined`: no room is left
 * and the state has to be spread out first.
 */
export function rankBetween(before: string | null, after: string | null): string | undefined {
  const low = before === null ? null : headOf(before);
  const high = after === null ? null : headOf(after);
  if (low === null && high === null) return encode(MIDDLE);
  if (low === null && high !== null) return high >= STEP ? encode(high - STEP) : undefined;
  if (high === null && low !== null) return low + STEP < SPAN ? encode(low + STEP) : undefined;
  if (low === null || high === null || before === null || after === null) return undefined;
  if (before >= after) return undefined;
  if (high - low > 1) return encode(Math.floor((low + high) / 2));
  const head = before.slice(0, HEAD);
  const tail = before.slice(HEAD);
  if (high === low) {
    const rank = head + midpoint(tail, after.slice(HEAD));
    return rank.length > RANK_MAX ? undefined : rank;
  }
  const rank = head + midpoint(tail, undefined);
  return rank.length > RANK_MAX ? undefined : rank;
}

/** Even ranks for `count` tasks in order, with the same room on both sides. */
export function spread(count: number): string[] {
  const first = MIDDLE - Math.floor(count / 2) * STEP;
  return Array.from({ length: count }, (_, index) => encode(first + index * STEP));
}

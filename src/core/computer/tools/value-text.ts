import { Buffer } from 'node:buffer';

/**
 * Finds a value of the vault in what a page shows (L23 §5.9, R5184). A page can print it in groups, in
 * an address or in capitals, so the text is compared without what stands between letters and digits.
 */

export interface Seeker {
  /** The length of the value. */
  size: number;
  exact: RegExp;
  forms: string[];
  /** What is left of the value, and how the text has to be read to compare it. */
  loose: { chars: string; keep: Keep } | null;
}

export interface HiddenValue {
  label: string;
  seeker: Seeker;
}

type Keep = (char: string) => boolean;
const isWord: Keep = (char) => /[\p{L}\p{N}]/u.test(char);
/** For a value that has hardly a letter or a digit. */
const isSign: Keep = (char) => !/[\s\p{Cf}\p{Pd}./\\]/u.test(char);
/** Fewer characters are in many texts by chance. */
const MIN_LOOSE = 6;

/** The value as it stands in a page, in an address and in quotes. */
function formsOf(value: string): string[] {
  const quoted = JSON.stringify(value).slice(1, -1);
  const escaped = value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  // Half of a pair of surrogates has no address.
  const whole = Buffer.from(value).toString();
  const address = encodeURIComponent(whole);
  const all = [value, value.replace(/\s+/g, ' ').trim(), quoted, escaped, address];
  all.push(address.replaceAll('%20', '+'), encodeURI(whole));
  return [...new Set(all)].filter((form) => form !== '').sort((a, b) => b.length - a.length);
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function exactOf(value: string, forms: string[]): RegExp {
  const any = forms.map(literal).join('|') || '(?!)';
  // A value of one or two characters is in every word. Only the whole word is the value.
  return value.length < 4
    ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, 'giu')
    : new RegExp(any, 'giu');
}

export function seekerOf(value: string): Seeker {
  const forms = formsOf(value);
  const loose = [isWord, isSign]
    .map((keep) => ({ chars: plainOf(value, keep).chars, keep }))
    .find(({ chars }) => [...chars].length >= MIN_LOOSE);
  return { size: value.length, exact: exactOf(value, forms), forms, loose: loose ?? null };
}

const ENTITY = /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));/iy;
const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const PERCENT = /(?:%[0-9a-f]{2})+/iy;
const ESCAPED = /\\u([0-9a-f]{4})/iy;

/** The characters that count, in lower case, each with its place in the text. */
interface Plain {
  chars: string;
  from: number[];
  to: number[];
}

function plainOf(text: string, keep: Keep): Plain {
  const plain: Plain = { chars: '', from: [], to: [] };
  const push = (char: string, from: number, to: number) => {
    if (!keep(char)) return;
    const small = char.toLowerCase();
    plain.chars += small;
    for (let unit = 0; unit < small.length; unit += 1) {
      plain.from.push(from);
      plain.to.push(to);
    }
  };
  const at = (pattern: RegExp, index: number) => {
    pattern.lastIndex = index;
    return pattern.exec(text);
  };
  /** One character that is written as several. Returns where the text goes on. */
  const coded = (index: number, first: string): number | null => {
    if (first === '&') {
      const [all, hex, decimal, name] = at(ENTITY, index) ?? [];
      if (all === undefined) return null;
      const code = hex !== undefined ? parseInt(hex, 16) : Number(decimal);
      const char = name
        ? NAMED[name.toLowerCase()]
        : code <= 0x10ffff && String.fromCodePoint(code);
      if (char) push(char, index, index + all.length);
      return index + all.length;
    }
    if (first === '\\') {
      const [all, hex = ''] = at(ESCAPED, index) ?? [];
      if (all === undefined) return null;
      push(String.fromCharCode(parseInt(hex, 16)), index, index + all.length);
      return index + all.length;
    }
    const [run] = at(PERCENT, index) ?? [];
    if (run === undefined) return null;
    const decoded = Buffer.from(run.replaceAll('%', ''), 'hex').toString('utf8');
    if (decoded.includes('\ufffd')) return null;
    let start = index;
    for (const char of decoded) {
      const end = start + 3 * Buffer.byteLength(char);
      push(char, start, end);
      start = end;
    }
    return index + run.length;
  };
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index) ?? 0);
    const next = /[&\\%]/.test(char) ? coded(index, char) : null;
    if (next === null) push(char, index, index + char.length);
    index = next ?? index + char.length;
  }
  return plain;
}

interface Span {
  from: number;
  to: number;
  label: string;
}

/** Puts `[<label>]` in the place of each value. */
export function hideValues(text: string, values: readonly HiddenValue[]): string {
  const read = new Map<Keep, Plain>();
  const spans = values.flatMap(({ label, seeker }): Span[] => {
    const found = [...text.matchAll(seeker.exact)].map(({ 0: match, index }) => ({
      from: index,
      to: index + match.length,
      label,
    }));
    if (!seeker.loose) return found;
    const { chars, keep } = seeker.loose;
    const plain = read.get(keep) ?? plainOf(text, keep);
    read.set(keep, plain);
    for (let at = plain.chars.indexOf(chars); at >= 0;) {
      const last = at + chars.length;
      found.push({ from: plain.from[at] ?? 0, to: plain.to[last - 1] ?? 0, label });
      at = plain.chars.indexOf(chars, last);
    }
    return found;
  });
  // The longest one first, so that its label stays where two begin together.
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  let shown = '';
  let end = 0;
  for (const span of spans) {
    if (span.from >= end) shown += `${text.slice(end, span.from)}[${span.label}]`;
    end = Math.max(end, span.to);
  }
  return shown + text.slice(end);
}

/** Whether a file has the value in it. A short one is in every file by chance. */
export function holdsValue(file: Buffer, { size, forms, loose }: Seeker): boolean {
  if (size < MIN_LOOSE) return false;
  if (forms.some((form) => file.includes(form) || file.includes(form, 0, 'utf16le'))) return true;
  if (!loose || loose.keep !== isWord) return false;
  const words = Buffer.allocUnsafe(file.length);
  let length = 0;
  for (const byte of file) {
    const upper = byte >= 0x41 && byte <= 0x5a;
    const word = upper || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39);
    if (word || byte >= 0x80) length = words.writeUInt8(upper ? byte + 0x20 : byte, length);
  }
  return words.subarray(0, length).includes(loose.chars);
}

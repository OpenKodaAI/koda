/**
 * The licences of others that a package of Koda may carry (L29 §5.12). A new one stops the build, so
 * a person reads it before the software gets in. No strong copyleft: Koda is MIT and one program
 * with what it bundles. LGPL is here for libvips, which is a library of its own beside `sharp`, and
 * MPL for `mediabunny`, whose files are unchanged.
 */
const ALLOWED: ReadonlySet<string> = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'LGPL-3.0-or-later',
  'MIT',
  'MPL-2.0',
  'OFL-1.1',
  'PSF-2.0',
  'Python-2.0',
  'Unlicense',
  'Zlib',
]);

/** Packages whose words are no SPDX expression, with what their licence file says. */
const MEANT: Readonly<Record<string, readonly [says: string, is: string]>> = {
  duck: ['BSD', 'BSD-2-Clause'],
  png: ['MIT OR Apache2', 'MIT OR Apache-2.0'],
  'sqlite-vec': ['MIT OR Apache', 'MIT OR Apache-2.0'],
  'sqlite-vec-*': ['MIT OR Apache', 'MIT OR Apache-2.0'],
};

export interface Declared {
  name: string;
  license?: unknown;
  licenses?: unknown;
}

/** `sqlite-vec-*` stands for the packages of each system. */
export const entryOf = <T>(table: Readonly<Record<string, T>>, name: string): T | undefined =>
  table[name] ??
  Object.entries(table).find(
    ([key]) => key.endsWith('*') && name.startsWith(key.slice(0, -1)),
  )?.[1];

/** The licence as `package.json` names it, in the old forms too. */
export function licenceOf({ name, license, licenses }: Declared): string {
  const one = (value: unknown): string =>
    typeof value === 'string'
      ? value.trim()
      : value !== null && typeof value === 'object' && 'type' in value
        ? String(value.type)
        : '';
  const said = Array.isArray(license) ? license : (licenses ?? license);
  const text = Array.isArray(said) ? said.map(one).join(' OR ') : one(said);
  const meant = entryOf(MEANT, name);
  return meant?.[0] === text ? meant[1] : text;
}

/** Whether Koda may carry it: each side of an AND, and one side of an OR. */
export function allowed(expression: string): boolean {
  const words = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  const either = (): boolean => {
    let result = both();
    while (words[0] === 'OR') {
      words.shift();
      const next = both();
      result ||= next;
    }
    return result;
  };
  const both = (): boolean => {
    let result = single();
    while (words[0] === 'AND') {
      words.shift();
      const next = single();
      result &&= next;
    }
    return result;
  };
  const single = (): boolean => {
    const word = words.shift();
    if (word !== '(') return word !== undefined && ALLOWED.has(word);
    const inner = either();
    return words.shift() === ')' && inner;
  };
  const result = either();
  return result && words.length === 0;
}

import type { OptionRow } from './readonly-options';
import type { Word } from './types';

/** Reads the words of a program with its option row (L09 §5.7.3), as `getopt_long` does. */

export interface ReadWords {
  /** The words that are no option and no value of one. */
  operands: Word[];
  /** Files that an option names. */
  files: string[];
  /** Each option as it is written in the row: `-r`, `--recursive`. */
  has: Set<string>;
  values: Map<string, string>;
  /** An option that the row does not have. What follows may be anything, so all of it is operands. */
  unknown: boolean;
  /**
   * The shell may put several words where the program takes one value (`-g *.ts`): which operand is
   * the pattern is then not known.
   */
  shifted: boolean;
}

type Kind = 'flag' | 'value' | 'file' | 'pair' | 'pairFile';

const list = (text: string | undefined) => (text ? text.split(' ') : []);

/** The long options of a row by name. Built once for each row. */
const longNames = new WeakMap<OptionRow, Map<string, Kind>>();

function longOf(row: OptionRow): Map<string, Kind> {
  const known = longNames.get(row);
  if (known) return known;
  const out = new Map<string, Kind>();
  const add = (names: string | undefined, kind: Kind) => {
    for (const name of list(names)) out.set(name, kind);
  };
  add(row.long, 'flag');
  add(row.longValues, 'value');
  add(row.longFiles, 'file');
  add(row.pairs, 'pair');
  add(row.pairFiles, 'pairFile');
  longNames.set(row, out);
  return out;
}

/** The option that `name` stands for: itself, or the only one that begins with it. */
function longOption(row: OptionRow, name: string): [string, Kind] | null {
  const all = longOf(row);
  const kind = all.get(name);
  if (kind) return [name, kind];
  if (row.exact || name === '') return null;
  const found = [...all].filter(([full]) => full.startsWith(name));
  return found.length === 1 && found[0] ? found[0] : null;
}

function letterKind(row: OptionRow, letter: string): Kind | null {
  if (row.flags?.includes(letter)) return 'flag';
  if (row.values?.includes(letter)) return 'value';
  return row.files?.includes(letter) ? 'file' : null;
}

export function readWords(row: OptionRow, args: readonly Word[]): ReadWords {
  const out: ReadWords = {
    operands: [],
    files: [],
    has: new Set(),
    values: new Map(),
    unknown: false,
    shifted: false,
  };
  let k = 0;
  const next = (): string => {
    k += 1;
    const word = args[k];
    if (word?.glob) {
      out.shifted = true;
      out.operands.push(word);
    }
    return word?.text ?? '';
  };
  const keep = (name: string, kind: Kind, value: string) => {
    out.values.set(name, value);
    if (kind === 'file' || kind === 'pairFile') out.files.push(value);
  };
  const giveUp = (value: string) => {
    out.unknown = true;
    if (value !== '') out.files.push(value);
    out.operands.push(...args.slice(k + 1).filter((word) => !word.text.startsWith('-')));
    k = args.length;
  };

  for (; k < args.length; k += 1) {
    const word = args[k];
    if (!word) break;
    const text = word.text;
    if (text === '--') {
      out.operands.push(...args.slice(k + 1));
      break;
    }
    if (!text.startsWith('-') || text === '-') {
      out.operands.push(word);
      continue;
    }
    if (text.startsWith('--')) {
      const eq = text.indexOf('=');
      const attached = eq < 0 ? null : text.slice(eq + 1);
      const option = longOption(row, text.slice(2, eq < 0 ? undefined : eq));
      if (!option) {
        giveUp(attached ?? '');
        break;
      }
      const [full, kind] = option;
      out.has.add(`--${full}`);
      if (kind === 'pair' || kind === 'pairFile') next();
      if (kind !== 'flag') keep(`--${full}`, kind, attached ?? next());
      continue;
    }
    if (row.numeric && /^-[0-9]+$/.test(text)) continue;
    for (let at = 1; at < text.length; at += 1) {
      const letter = text.charAt(at);
      const kind = letterKind(row, letter);
      const rest = text.slice(at + 1);
      if (kind === null) {
        giveUp(rest);
        break;
      }
      out.has.add(`-${letter}`);
      if (kind === 'flag') continue;
      keep(`-${letter}`, kind, rest === '' ? next() : rest);
      break;
    }
  }
  return out;
}

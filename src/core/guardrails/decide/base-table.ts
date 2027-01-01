import type { EffectiveMode } from '@koda/contracts/entities/guardrails';
import type { ToolClass } from '@koda/contracts/entities/tool';

/**
 * The base table of L09 §5.3: effective mode × class (and location). Strictness is
 * `deny` > `ask` > `allow`; a call gets the strictest cell across its classes (AC 2).
 */

export type Outcome = 'allow' | 'ask' | 'deny';
type Row = readonly [plan: Outcome, ask: Outcome, autoEdit: Outcome, fullAccess: Outcome];

/** Rows of §5.3, named as in the table. */
export const BASE_TABLE = {
  inert: ['allow', 'allow', 'allow', 'allow'],
  readInside: ['allow', 'allow', 'allow', 'allow'],
  readOutside: ['ask', 'ask', 'ask', 'allow'],
  networkRead: ['allow', 'allow', 'allow', 'allow'],
  writeInside: ['deny', 'ask', 'allow', 'allow'],
  writeOutside: ['deny', 'ask', 'ask', 'allow'],
  writeNetwork: ['deny', 'ask', 'ask', 'allow'],
  execute: ['deny', 'ask', 'ask', 'allow'],
  send: ['deny', 'ask', 'ask', 'allow'],
  spend: ['deny', 'ask', 'ask', 'ask'],
  delete: ['deny', 'ask', 'ask', 'allow'],
  publish: ['deny', 'ask', 'ask', 'allow'],
  computer: ['deny', 'ask', 'ask', 'allow'],
} as const satisfies Record<string, Row>;

export type BaseRow = keyof typeof BASE_TABLE;

const COLUMN: Record<EffectiveMode, 0 | 1 | 2 | 3> = {
  plan: 0,
  ask: 1,
  'auto-edit': 2,
  'full-access': 3,
};

const RANK: Record<Outcome, number> = { allow: 0, ask: 1, deny: 2 };

export function stricter(a: Outcome, b: Outcome): Outcome {
  return RANK[a] >= RANK[b] ? a : b;
}

export interface Location {
  /** Every read target is inside the read roots (no targets: inside). */
  readInside: boolean;
  /** Every write target is inside the write roots (no targets: inside). */
  writeInside: boolean;
}

/** The table rows a call's classes select. */
export function rowsFor(classes: readonly ToolClass[], location: Location): BaseRow[] {
  if (classes.length === 0) return ['inert'];
  const set = new Set(classes);
  const rows: BaseRow[] = [];
  for (const cls of set) {
    switch (cls) {
      case 'read':
        rows.push(location.readInside ? 'readInside' : 'readOutside');
        break;
      case 'network':
        rows.push(set.has('write') ? 'writeNetwork' : 'networkRead');
        break;
      case 'write':
        if (set.has('network')) rows.push('writeNetwork');
        else rows.push(location.writeInside ? 'writeInside' : 'writeOutside');
        break;
      default:
        rows.push(cls);
    }
  }
  return rows;
}

export function cell(row: BaseRow, mode: EffectiveMode): Outcome {
  return BASE_TABLE[row][COLUMN[mode]];
}

/** The strictest cell across the call's classes (§5.3, AC 2). */
export function baseOutcome(
  classes: readonly ToolClass[],
  location: Location,
  mode: EffectiveMode,
): Outcome {
  return rowsFor(classes, location).reduce<Outcome>(
    (out, row) => stricter(out, cell(row, mode)),
    'allow',
  );
}

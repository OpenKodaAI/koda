import { SETTINGS_REGISTRY, isSettingKey } from '@koda/contracts/settings';
import type { CoveredValue } from '../types';
import { higherNumber, lowerNumber } from './helpers';

/**
 * Set-based narrowing of list values (L03 §5.14 item 1, adv-m3 tools #1): "an overlay row can only
 * narrow, whoever wrote it". A list is never compared by its length: the narrower of two deny
 * lists is their union (it denies everything either denies), the narrower of two allow lists their
 * intersection (it allows only what both allow). Every `guardrails.*` value is parsed with the
 * setting's own schema first; a value that does not parse never wins, so a foreign overlay row
 * (or a found row) cannot put an out-of-range number or a malformed list into a signed row.
 */

type Parsed = { ok: true; value: unknown } | { ok: false };

function parseJson(value: CoveredValue): Parsed {
  if (typeof value !== 'string') return { ok: false };
  try {
    return { ok: true, value: JSON.parse(value) as unknown };
  } catch {
    return { ok: false };
  }
}

const ident = (x: unknown) => JSON.stringify(x);

function asList(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/** `a ∪ b`, `a`'s order first. */
export function union(a: readonly unknown[], b: readonly unknown[]): unknown[] {
  const seen = new Set(a.map(ident));
  const out = [...a];
  for (const x of b) {
    if (seen.has(ident(x))) continue;
    seen.add(ident(x));
    out.push(x);
  }
  return out;
}

export function intersection(a: readonly unknown[], b: readonly unknown[]): unknown[] {
  const inB = new Set(b.map(ident));
  return a.filter((x) => inB.has(ident(x)));
}

export function isSubset(a: readonly unknown[], b: readonly unknown[]): boolean {
  const inB = new Set(b.map(ident));
  return a.every((x) => inB.has(ident(x)));
}

/**
 * The narrower of two JSON list texts: `'more'` (a deny list, a class list: the union narrows) or
 * `'fewer'` (an allow list: the intersection narrows). Returns `a` or `b` when one already is the
 * narrower, else the combined list as JSON text. `valid` decides which inputs count at all.
 */
export function narrowerList(
  direction: 'more' | 'fewer',
  a: CoveredValue,
  b: CoveredValue,
  valid: (list: unknown[]) => boolean = () => true,
): CoveredValue {
  const pa = parseJson(a);
  const pb = parseJson(b);
  const la = pa.ok ? asList(pa.value) : null;
  const lb = pb.ok ? asList(pb.value) : null;
  const okA = la !== null && valid(la);
  const okB = lb !== null && valid(lb);
  if (!okB || lb === null) return a;
  if (!okA || la === null) return b;
  if (direction === 'more') {
    if (isSubset(lb, la)) return a;
    if (isSubset(la, lb)) return b;
    const combined = union(la, lb);
    // A union the schema refuses (too many entries) cannot be stored: keep the stored side.
    return valid(combined) ? JSON.stringify(combined) : a;
  }
  if (isSubset(la, lb)) return a;
  if (isSubset(lb, la)) return b;
  return JSON.stringify(intersection(la, lb));
}

function schemaOf(key: string): { safeParse(v: unknown): { success: boolean } } | undefined {
  if (!isSettingKey(key)) return undefined;
  return SETTINGS_REGISTRY[key].schema as { safeParse(v: unknown): { success: boolean } };
}

/** True when `value` (JSON text) is a value the setting's schema accepts. */
export function validSetting(key: string, value: CoveredValue): boolean {
  const schema = schemaOf(key);
  const parsed = parseJson(value);
  return schema !== undefined && parsed.ok && schema.safeParse(parsed.value).success;
}

/** The narrower of two stored JSON values of a `guardrails.*` key (L09 §2.5, L03 §5.14). */
export function narrowerSetting(key: string, a: CoveredValue, b: CoveredValue): CoveredValue {
  if (!isSettingKey(key)) return a;
  const def = SETTINGS_REGISTRY[key] as { covered?: { narrower: string } };
  const direction = def.covered?.narrower;
  const okA = validSetting(key, a);
  const okB = validSetting(key, b);
  if (!okB) return a;
  if (!okA) return b;
  switch (direction) {
    case 'lower':
      return lowerNumber(a, b);
    case 'higher':
      return higherNumber(a, b);
    case 'longer-list':
      // A deny list: more entries deny more. The union, never "the longer one".
      return narrowerList('more', a, b, (list) => validSetting(key, JSON.stringify(list)));
    case 'shorter-list':
      // An allow list (extra sandbox reads): the intersection, never "the shorter one".
      return narrowerList('fewer', a, b, (list) => validSetting(key, JSON.stringify(list)));
    default:
      return a;
  }
}

import type { CardRule, Item } from './ports';

/** Currencies that a payment service counts whole, and those with three places. */
const WHOLE = new Set('BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF'.split(' '));
const THREE = new Set('BHD JOD KWD OMR TND'.split(' '));

function numeric(value: unknown): number | undefined {
  const number =
    typeof value === 'string' && /^-?\d{1,12}(?:\.\d{1,6})?$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

/** Without its currency an amount says nothing, so it is left out. */
export function amountOf(rule: CardRule, values: unknown[], currencies: unknown[]): Item['amount'] {
  if (rule.kind !== 'payment' && rule.kind !== 'product') return undefined;
  const raw = values.map(numeric).find((value) => value !== undefined);
  const code = currencies.find(
    (value): value is string => typeof value === 'string' && /^[a-z]{3}$/i.test(value),
  );
  if (raw === undefined || code === undefined) return undefined;
  const currency = code.toUpperCase();
  const places = WHOLE.has(currency) ? 0 : THREE.has(currency) ? 3 : 2;
  return { value: rule.cents ? raw / 10 ** places : raw, currency };
}

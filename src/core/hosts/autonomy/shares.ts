import type { HostRow } from '../registry';

/**
 * What is left to give of the budgets, in percent (L24b §5.33.7). A host that did not hear yet that
 * it is over still has its share. The one that asks is not counted.
 */
export const shareLeft = (
  rows: readonly HostRow[],
  exceptId: string,
  isTold: (hostId: string) => boolean,
): number =>
  rows
    .filter(
      ({ id, kind, autonomy, abandoned_at: given }) =>
        id !== exceptId && kind !== 'local' && given === null && (autonomy === 'on' || isTold(id)),
    )
    .reduce((left, { autonomy_envelope_pct: pct }) => Math.max(0, left - pct), 100);

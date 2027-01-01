/**
 * Contract version (L01 §5.9). Before 1.0 a client requires the same `0.<minor>`; from 1.0 the
 * same major. Bump the minor for any incompatible change while pre-1.0. 0.2 is the M1 freeze, 0.3 the M2 freeze,
 * 0.4 the M3 freeze, 0.5 the M4 freeze, 0.6 the M5 freeze, 0.7 the M6 freeze,
 * 0.8 the M7 freeze, 0.9 the M8 freeze, 0.10 the M9 freeze,
 * 0.11 the M10 freeze and 0.12 the M11 freeze.
 */
export const CONTRACT_VERSION = '0.12.0';

function parse(version: string): [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether a client speaking `client` may talk to a Core speaking `core`. */
export function isContractCompatible(core: string, client: string): boolean {
  const a = parse(core);
  const b = parse(client);
  if (!a || !b) return false;
  if (a[0] === 0 || b[0] === 0) return a[0] === b[0] && a[1] === b[1];
  return a[0] === b[0];
}

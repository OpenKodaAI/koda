import { AppVersionSchema } from '@koda/contracts/entities/release';

/** The parts of `1.5.0-beta.2`, or undefined for anything that is no version of Koda. */
function parts(version: string) {
  if (!AppVersionSchema.safeParse(version).success) return undefined;
  const [core = '', ...rest] = version.split('-');
  return { core: core.split('.').map(Number), pre: rest.length ? rest.join('-').split('.') : [] };
}

/** SemVer §11: two parts of a pre-release. A number is below a word. */
function comparePart(a: string, b: string): number {
  const [x, y] = [a, b].map((part) => (/^\d+$/.test(part) ? Number(part) : undefined));
  if (x !== undefined && y !== undefined) return x - y;
  if (x !== undefined) return -1;
  if (y !== undefined) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Below zero when `a` is older than `b`. Something that is no version is older than every one. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return Number(x !== undefined) - Number(y !== undefined);
  for (let i = 0; i < 3; i += 1) {
    const difference = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (difference !== 0) return difference;
  }
  // A version comes after its own pre-releases.
  if (x.pre.length === 0 || y.pre.length === 0)
    return Number(y.pre.length > 0) - Number(x.pre.length > 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i += 1) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    const difference = comparePart(p, q);
    if (difference !== 0) return difference;
  }
  return 0;
}

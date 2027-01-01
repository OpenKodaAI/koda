/**
 * ID prefixes (L00 §4.1). A prefix is defined once, here. IDs are `<prefix>_<ULID>`, except the
 * fixed well-known ids listed in `WELL_KNOWN_IDS`. Zod-free: safe to import anywhere.
 */
export const ID_PREFIXES = [
  // Agents
  'agt',
  'tpl',
  'drf',
  'imp',
  // Conversations
  'cnv',
  'ses',
  'run',
  'stp',
  'msg',
  'apr',
  'chk',
  'cmp',
  'frm',
  'dec',
  'sfm',
  'prc',
  'shj',
  // Work
  'tsk',
  'sub',
  'tev',
  'wfs',
  'lbl',
  'aut',
  'rtn',
  'arn',
  'inb',
  'evt',
  /** Source link, sync outbox row and event subscription (L17 §2.2, L18 §2.3). */
  'tsl',
  'tso',
  'evs',
  // Knowledge
  'skl',
  'mem',
  'ems',
  'kno',
  'art',
  'upl',
  'blb',
  // Providers
  'prv',
  'crd',
  'prr',
  'acp',
  'use',
  'bud',
  'rul',
  'fac',
  // Integrations
  'acc',
  'iac',
  'mcp',
  'oac',
  'ogr',
  'eli',
  'ihg',
  // Code
  'rep',
  'wtr',
  'gpr',
  'trm',
  'rvn',
  'pxp',
  // Machines
  'hst',
  'pfw',
  'dev',
  'pai',
  'bpr',
  'cus',
  // Kernel
  'sec',
  'vk',
  'job',
  'usr',
] as const;

export type IdPrefix = (typeof ID_PREFIXES)[number];

/** A prefixed identifier, e.g. `Id<'agt'>` is `agt_01J…`. */
export type Id<P extends IdPrefix> = `${P}_${string}`;

/** Fixed ids that are not ULIDs. */
export const WELL_KNOWN_IDS = ['hst_local', 'usr_local'] as const;

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const PREFIXES: ReadonlySet<string> = new Set(ID_PREFIXES);

/** True when `value` is `<prefix>_<ULID>` (or a well-known id with that prefix). */
export function isId<P extends IdPrefix>(prefix: P, value: unknown): value is Id<P> {
  if (typeof value !== 'string') return false;
  if ((WELL_KNOWN_IDS as readonly string[]).includes(value)) return value.startsWith(`${prefix}_`);
  const cut = value.indexOf('_');
  return value.slice(0, cut) === prefix && ULID.test(value.slice(cut + 1));
}

/** The prefix of a well-formed id, or `undefined`. */
export function idPrefix(value: string): IdPrefix | undefined {
  const prefix = value.slice(0, value.indexOf('_'));
  return PREFIXES.has(prefix) ? (prefix as IdPrefix) : undefined;
}

import type Database from 'better-sqlite3';
import { TOOL_CLASSES } from '@koda/contracts/entities/tool';
import { SETTINGS_REGISTRY, isSettingKey } from '@koda/contracts/settings';
import { narrowerList, narrowerSetting } from './sets';
import type { CoveredEntry, CoveredValue, Row } from '../types';
import { byOrder, defaultEntry, fewerEntries, grantEntry } from './helpers';

/**
 * The covered tables of L03 (`trusted_folders`), L10 (`agents` permission columns under
 * `perm_mac`), L08 (`tool_definitions` overrides) and L26 (`settings` rows `guardrails.*`).
 * Registered at M3 by package M on the owners' behalf until each owner registers its own.
 */

const lowerFlag = byOrder([0, 1]);

interface Dir {
  path: string;
  access: 'read' | 'write';
}

function dirList(value: CoveredValue): Dir[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    const out: Dir[] = [];
    for (const d of parsed) {
      if (typeof d !== 'object' || d === null) return null;
      const { path, access } = d as { path?: unknown; access?: unknown };
      if (typeof path !== 'string' || (access !== 'read' && access !== 'write')) return null;
      out.push({ path, access });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * The narrower of two extra-folder lists (adv-m3 tools #13): only folders in both, each with the
 * lesser access (`read` before `write`); a malformed list never wins.
 */
export function narrowerDirs(a: CoveredValue, b: CoveredValue): CoveredValue {
  const la = dirList(a);
  const lb = dirList(b);
  if (lb === null) return a;
  if (la === null) return b;
  const inB = new Map(lb.map((d) => [d.path, d.access]));
  const kept = la
    .filter((d) => inB.has(d.path))
    .map((d) => ({
      path: d.path,
      access: d.access === 'read' || inB.get(d.path) === 'read' ? 'read' : 'write',
    }))
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const text = JSON.stringify(kept);
  if (dirList(a)?.length === kept.length && JSON.stringify(sortDirs(la)) === text) return a;
  if (dirList(b)?.length === kept.length && JSON.stringify(sortDirs(lb)) === text) return b;
  return text;
}

const sortDirs = (list: Dir[]) =>
  [...list]
    .map((d) => ({ path: d.path, access: d.access }))
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));

/**
 * `agents.extra_dirs`: the agent's `agent_extra_dirs` rows as one covered value, ordered by path
 * (L10 §2; adv-m3 tools #13). A reset or merge writes the narrowed list back.
 */
const extraDirsColumn = {
  select: `select coalesce(json_group_array(json_object('path', d.path, 'access', d.access)), '[]')
    from (select path, access from agent_extra_dirs where agent_id = t.id order by path) d`,
  write(conn: Database.Database, key: string, value: CoveredValue) {
    const keep = new Map((dirList(value) ?? []).map((d) => [d.path, d.access]));
    const rows = conn
      .prepare('select path, access from agent_extra_dirs where agent_id = ?')
      .all(key) as Dir[];
    for (const row of rows) {
      const access = keep.get(row.path);
      if (access === undefined) {
        conn
          .prepare('delete from agent_extra_dirs where agent_id = ? and path = ?')
          .run(key, row.path);
      } else if (access !== row.access) {
        conn
          .prepare('update agent_extra_dirs set access = ? where agent_id = ? and path = ?')
          .run(access, key, row.path);
      }
    }
  },
};

export const trustedFoldersEntry: CoveredEntry = grantEntry({
  table: 'trusted_folders',
  owner: 'L03 §5.13',
  key: ['path'],
  columns: ['path', 'granted_at', 'granted_by', 'config_hash', 'revoked_at'],
  narrower: (_column, a) => a,
});

/** L10 §2 "Covered columns and their defaults". */
export const AGENT_DEFAULTS: Row = {
  // adv-m3 tools #13: the file scope an agent row grants is covered too.
  output_dir: '',
  fallback_model_id: null,
  restrict_to_output_dir: 1,
  extra_dirs: '[]',
  perm_mode: 'ask',
  perm_send: 0,
  perm_spend: 0,
  perm_delete: 0,
  perm_publish: 0,
  perm_audience: 'only-me',
  external_memory: 'off',
  external_knowledge: 0,
  external_runtime_acks: '[]',
  fallback_allow_crossing: 0,
};

export function agentsEntry(defaultDir: (id: string) => string = () => ''): CoveredEntry {
  return defaultEntry({
    table: 'agents',
    owner: 'L10 §2',
    key: ['id'],
    columns: Object.keys(AGENT_DEFAULTS),
    macColumn: 'perm_mac',
    defaultFor: (row) => ({ ...AGENT_DEFAULTS, output_dir: defaultDir(String(row.id ?? '')) }),
    narrowerAt(key, column, a, b) {
      if (column === 'output_dir') return a === b ? a : defaultDir(key);
      return this.narrower(column, a, b);
    },
    // A deleted agent grants nothing (N9): reported by the load, never restored.
    restoresDeleted: () => false,
    derived: { extra_dirs: extraDirsColumn },
    narrower(column, a, b) {
      switch (column) {
        case 'output_dir':
          // Unrelated directories have no subset ordering. Only the isolated reset is safe.
          return a === b ? a : '';
        case 'fallback_model_id':
          return a;
        case 'restrict_to_output_dir':
          return byOrder([1, 0])(a, b);
        case 'extra_dirs':
          return narrowerDirs(a, b);
        case 'perm_mode':
          return byOrder(['plan', 'ask', 'auto-edit', 'full-access'])(a, b);
        case 'perm_audience':
          return byOrder(['only-me', 'workspace', 'anyone'])(a, b);
        case 'external_memory':
          return byOrder(['off', 'pinned', 'pinned-and-recall'])(a, b);
        case 'external_runtime_acks':
          return fewerEntries(a, b);
        default:
          return lowerFlag(a, b);
      }
    },
  });
}

function classList(value: CoveredValue): string[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    // Only catalogue classes count (L00 §4.9): an unknown name neither narrows nor is kept.
    return Array.isArray(parsed) &&
      parsed.length <= TOOL_CLASSES.length &&
      parsed.every((c) => typeof c === 'string' && (TOOL_CLASSES as readonly string[]).includes(c))
      ? (parsed as string[])
      : null;
  } catch {
    return null;
  }
}

const toolsBase = defaultEntry({
  table: 'tool_definitions',
  owner: 'L08 §2.1',
  key: ['name'],
  columns: ['classes_override', 'enabled'],
  context: ['classes', 'origin'],
  defaults: { classes_override: null, enabled: 1 },
  // A deleted definition is not exposed (the registry reads no row as disabled; N9).
  restoresDeleted: () => false,
  narrower(column, a, b) {
    if (column === 'enabled') return lowerFlag(a, b);
    // More effective classes allow less: compared as sets, the union narrows (adv-m3 tools #1,
    // #23). `null` (no override) is the widest; a malformed list never wins.
    const valid = (list: unknown[]) => classList(JSON.stringify(list)) !== null;
    if (a === null) return classList(b) !== null ? b : a;
    if (b === null) return a;
    return narrowerList('more', a, b, valid);
  },
});

export const toolDefinitionsEntry: CoveredEntry = {
  ...toolsBase,
  // `classes_override` is kept only when it only adds classes (L08 §5.3 step 3, core5#2). A
  // native tool's effective classes are always its code-declared ones plus the override, so any
  // valid override only adds; the uncovered `classes` cache is never trusted for it (adv-m3
  // tools #23). Other origins (M5) compare as sets against their declared classes.
  sanitize(found) {
    const override = classList(found.classes_override ?? null);
    const declared = classList(found.classes ?? null) ?? [];
    const keepsOverride =
      override !== null &&
      // An empty native override adds no class. The declaration in code remains in force.
      (found.origin === 'native'
        ? override.length > 0
        : declared.every((c) => override.includes(c)));
    const enabled = lowerFlag(found.enabled ?? 1, 1);
    const row: Row = {
      ...found,
      classes_override: keepsOverride ? (found.classes_override ?? null) : null,
      enabled,
    };
    const same =
      row.classes_override === (found.classes_override ?? null) && enabled === found.enabled;
    return { action: same ? 'kept_narrower' : 'reset_to_default', row };
  },
};

export { narrowerSetting };

/** The registry default of a `guardrails.*` key as stored JSON text (`null` when derived). */
export function settingDefault(key: string): CoveredValue {
  if (!isSettingKey(key)) return null;
  const spec = SETTINGS_REGISTRY[key].default as { value?: unknown };
  return 'value' in spec ? JSON.stringify(spec.value) : null;
}

export const guardrailSettingsEntry: CoveredEntry = defaultEntry({
  table: 'settings',
  owner: 'L26 §2.1, L09 §2.5',
  key: ['key'],
  columns: ['value'],
  where: "key glob 'guardrails.*'",
  narrower: (_column, a) => a,
  narrowerAt: (key, _column, a, b) => narrowerSetting(key, a, b),
  defaultFor: (row) => ({ key: row.key ?? null, value: settingDefault(String(row.key ?? '')) }),
  // A `guardrails.*` row deleted after the load reads and is restored as its last value (N9).
  restoreRow: (_conn, known) => ({ ...known, updated_at: 0, updated_by: 'system' }),
});

/**
 * R102 (L04 §2.2): the two provider consents of the same kind as `agents.fallback_allow_crossing`.
 * A missing or failing row reads as consent withheld (0).
 */
export const modelDefaultsEntry: CoveredEntry = defaultEntry({
  table: 'model_defaults',
  owner: 'L04 §2.5, R102',
  key: ['id'],
  columns: ['fallback_allow_crossing', 'fallback_model_id'],
  defaults: { fallback_allow_crossing: 0 },
  seeded: () => [{ id: 1, fallback_model_id: null, fallback_allow_crossing: 0 }],
  // A deleted row reads as consent withheld (N9).
  restoresDeleted: () => false,
  // An overlay cannot replace the model. The reset revokes only the permission to cross.
  narrower: (column, a, b) => (column === 'fallback_model_id' ? a : lowerFlag(a, b)),
});

export const providerCredentialsEntry: CoveredEntry = defaultEntry({
  table: 'provider_credentials',
  owner: 'L04 §2.2, R102',
  key: ['id'],
  columns: ['rotate_on_limit'],
  defaults: { rotate_on_limit: 0 },
  // A deleted row reads as consent withheld (N9).
  restoresDeleted: () => false,
  narrower: (_column, a, b) => lowerFlag(a, b),
});

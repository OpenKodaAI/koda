/**
 * Keyboard shortcut catalogue and key grammar (L26 §5.4). Zod-free: the renderer may import it to
 * show reserved and conflict warnings before saving; the Core applies the same rules in
 * `settings.setShortcut` and `settings.importLegacy`. User overrides live in the device-scope
 * setting `shortcuts.overrides` (settings.ts); `[]` there means unassigned.
 */

export type ShortcutGroup = 'general' | 'navigation' | 'chat' | 'code' | 'global';
/** Where a shortcut is live. `any` overlaps every context (§5.4 conflict rule). */
export type ShortcutContext = 'any' | 'chat' | 'code' | 'composer';
/** `global` shortcuts are registered by main with `globalShortcut` (local desktop only). */
export type ShortcutScope = 'app' | 'global';
/** `mac` uses Cmd for `mod`; `other` (Windows, Linux) uses Ctrl. */
export type ShortcutPlatform = 'mac' | 'other';

export interface ShortcutDefaultKeys {
  mac: readonly string[];
  other: readonly string[];
}

export interface ShortcutSpec {
  id: string;
  group: ShortcutGroup;
  /** i18n key in the renderer's settings namespace. */
  labelKey: string;
  /** `[]` = unassigned by default. */
  defaultKeys: ShortcutDefaultKeys;
  context: ShortcutContext;
  scope: ShortcutScope;
}

export const SHORTCUT_MODIFIERS = ['mod', 'ctrl', 'alt', 'shift'] as const;
export type ShortcutModifier = (typeof SHORTCUT_MODIFIERS)[number];

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DIGITS = '0123456789'.split('');
const FKEYS = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);
const NAMED = ['enter', 'esc', 'tab', 'space', 'up', 'down', 'left', 'right'];
const PUNCTUATION = ['[', ']', ',', '.', '/', '\\', ';', "'", '`', '-', '=', '@'];

/** The one non-modifier key of a binding (§5.4 key grammar). */
export const SHORTCUT_KEYS: readonly string[] = [
  ...LETTERS,
  ...DIGITS,
  ...FKEYS,
  ...NAMED,
  ...PUNCTUATION,
];

/** Keys a binding may use without a modifier, only in contexts `chat`/`composer` (§5.4). */
export const BARE_KEYS: readonly string[] = ['esc', 'enter', 'up', '/', '@'];

/** Longest binding: four distinct modifiers plus one key. */
export const MAX_SHORTCUT_TOKENS = 5;

const MODIFIER_SET: ReadonlySet<string> = new Set(SHORTCUT_MODIFIERS);
const KEY_SET: ReadonlySet<string> = new Set(SHORTCUT_KEYS);

function same(mac: string[]): ShortcutDefaultKeys {
  return { mac, other: mac };
}

function entry(
  id: string,
  group: ShortcutGroup,
  keys: ShortcutDefaultKeys,
  context: ShortcutContext = 'any',
  scope: ShortcutScope = 'app',
): ShortcutSpec {
  return { id, group, labelKey: `shortcutLabels.${id}`, defaultKeys: keys, context, scope };
}

/**
 * The catalogue (moved from `renderer/src/mocks/settings.ts`). `send`/`newline` show the
 * `sendWith = 'enter'` bindings; with `mod-enter` the Core swaps them (§5.1 `sendWith`).
 */
export const SHORTCUT_CATALOGUE: readonly ShortcutSpec[] = [
  // General
  entry('quick-search', 'general', same(['mod', 'K'])),
  entry('toggle-sidebar', 'general', same(['mod', 'B'])),
  entry('toggle-right-panel', 'general', same(['mod', '.'])),
  entry('open-settings', 'general', same(['mod', ','])),
  entry('new-chat', 'general', same(['mod', 'N'])),
  entry('new-tab', 'general', same(['mod', 'T'])),
  entry('close-tab', 'general', same(['mod', 'W'])),
  entry('reopen-tab', 'general', same(['mod', 'shift', 'T'])),
  entry('toggle-theme', 'general', same(['mod', 'shift', 'L'])),
  entry('shortcut-help', 'general', same(['mod', '/'])),
  // Navigation
  entry('go-back', 'navigation', same(['mod', '['])),
  entry('go-forward', 'navigation', same(['mod', ']'])),
  entry('tab-1', 'navigation', same(['mod', '1'])),
  entry('tab-last', 'navigation', same(['mod', '9'])),
  entry('next-tab', 'navigation', same(['ctrl', 'tab'])),
  entry('prev-tab', 'navigation', same(['ctrl', 'shift', 'tab'])),
  entry('go-inbox', 'navigation', same(['mod', 'shift', 'I'])),
  entry('go-tasks', 'navigation', same(['mod', 'shift', 'K'])),
  entry('go-agents', 'navigation', same(['mod', 'shift', 'A'])),
  // Chat
  entry('send', 'chat', same(['enter']), 'composer'),
  entry('newline', 'chat', same(['shift', 'enter']), 'composer'),
  entry('stop', 'chat', same(['esc']), 'chat'),
  entry('mention', 'chat', same(['@']), 'composer'),
  entry('slash', 'chat', same(['/']), 'composer'),
  entry('attach', 'chat', same(['mod', 'U']), 'composer'),
  entry('edit-last', 'chat', same(['up']), 'composer'),
  entry('copy-last', 'chat', same(['mod', 'shift', 'C']), 'chat'),
  // Code
  entry('open-terminal', 'code', same(['ctrl', '`']), 'code'),
  entry('commit', 'code', same(['mod', 'enter']), 'code'),
  entry('next-change', 'code', same(['alt', 'down']), 'code'),
  entry('prev-change', 'code', same(['alt', 'up']), 'code'),
  entry('open-pr', 'code', same(['mod', 'shift', 'P']), 'code'),
  entry('stage-file', 'code', same(['mod', 'shift', 'S']), 'code'),
  // Global (registered by main; L23 §5.7, L09 §5.16)
  entry(
    'stop-computer-use',
    'global',
    { mac: ['ctrl', 'alt', 'mod', 'K'], other: ['ctrl', 'alt', 'shift', 'S'] },
    'any',
    'global',
  ),
  entry('kill-switch', 'global', same(['ctrl', 'alt', 'shift', 'K']), 'any', 'global'),
  entry('show-koda', 'global', same([]), 'any', 'global'),
];

const CATALOGUE_BY_ID: ReadonlyMap<string, ShortcutSpec> = new Map(
  SHORTCUT_CATALOGUE.map((s) => [s.id, s]),
);

export function shortcutSpec(id: string): ShortcutSpec | undefined {
  return CATALOGUE_BY_ID.get(id);
}

export function isShortcutId(id: string): boolean {
  return CATALOGUE_BY_ID.has(id);
}

/** Grammar only: distinct modifiers followed by exactly one key, or `[]` (unassigned). */
export function isValidKeyGrammar(keys: readonly string[]): boolean {
  if (keys.length === 0) return true;
  if (keys.length > MAX_SHORTCUT_TOKENS) return false;
  const key = keys[keys.length - 1];
  const mods = keys.slice(0, -1);
  if (key === undefined || !KEY_SET.has(key)) return false;
  if (!mods.every((m) => MODIFIER_SET.has(m))) return false;
  return new Set(mods).size === mods.length;
}

/**
 * Canonical form for comparison on one platform: modifiers ordered, and on `other` `mod` is Ctrl,
 * so `mod+K` and `ctrl+K` are the same binding there.
 */
export function normalizeKeys(keys: readonly string[], platform: ShortcutPlatform): string {
  const key = keys[keys.length - 1] ?? '';
  const mods = new Set(
    keys.slice(0, -1).map((m) => (platform === 'other' && m === 'mod' ? 'ctrl' : m)),
  );
  const ordered = SHORTCUT_MODIFIERS.filter((m) => mods.has(m));
  return [...ordered, key].join('+');
}

const RESERVED: Readonly<Record<ShortcutPlatform | 'all', readonly string[][]>> = {
  all: [
    ['mod', 'Q'],
    ['mod', 'C'],
    ['mod', 'V'],
    ['mod', 'X'],
    ['mod', 'Z'],
    ['mod', 'A'],
    ['mod', 'shift', 'Z'],
    ['tab'],
  ],
  mac: [
    ['mod', 'H'],
    ['mod', 'M'],
    ['mod', '`'],
  ],
  other: [['alt', 'F4']],
};

/** `shortcut.reserved` (§5.4). */
export function isReservedShortcut(keys: readonly string[], platform: ShortcutPlatform): boolean {
  if (keys.length === 0) return false;
  const norm = normalizeKeys(keys, platform);
  return [...RESERVED.all, ...RESERVED[platform]].some((r) => normalizeKeys(r, platform) === norm);
}

/**
 * Why a binding is refused for a shortcut, or `null` when it is acceptable: grammar, bare keys
 * (contexts `chat`/`composer` and `BARE_KEYS` only) and the two-modifier rule for `global`.
 */
export function shortcutBindingProblem(
  spec: ShortcutSpec,
  keys: readonly string[],
  platform: ShortcutPlatform,
): 'shortcut.invalid' | 'shortcut.reserved' | null {
  if (!isValidKeyGrammar(keys)) return 'shortcut.invalid';
  if (keys.length === 0) return null;
  if (isReservedShortcut(keys, platform)) return 'shortcut.reserved';
  const modifiers = keys.length - 1;
  if (modifiers === 0) {
    const bareOk = spec.context === 'chat' || spec.context === 'composer';
    const key = keys[0] ?? '';
    if (!bareOk || !BARE_KEYS.includes(key) || spec.scope === 'global') return 'shortcut.invalid';
  }
  if (spec.scope === 'global' && modifiers < 2) return 'shortcut.invalid';
  return null;
}

/** §5.4: `any` overlaps every context, a `global` shortcut overlaps every shortcut. */
export function shortcutsOverlap(a: ShortcutSpec, b: ShortcutSpec): boolean {
  if (a.scope === 'global' || b.scope === 'global') return true;
  return a.context === 'any' || b.context === 'any' || a.context === b.context;
}

/** Effective keys of a shortcut on a platform: the override (`[]` = unassigned) or the default. */
export function effectiveKeys(
  spec: ShortcutSpec,
  overrides: Readonly<Record<string, readonly string[]>>,
  platform: ShortcutPlatform,
): readonly string[] {
  return Object.hasOwn(overrides, spec.id)
    ? (overrides[spec.id] ?? [])
    : spec.defaultKeys[platform];
}

/** Ids of the other shortcuts that `keys` would collide with for `id` (`shortcut.conflict`). */
export function shortcutConflicts(
  id: string,
  keys: readonly string[],
  overrides: Readonly<Record<string, readonly string[]>>,
  platform: ShortcutPlatform,
): string[] {
  const spec = shortcutSpec(id);
  if (!spec || keys.length === 0) return [];
  const norm = normalizeKeys(keys, platform);
  return SHORTCUT_CATALOGUE.filter((other) => {
    if (other.id === id || !shortcutsOverlap(spec, other)) return false;
    const theirs = effectiveKeys(other, overrides, platform);
    return theirs.length > 0 && normalizeKeys(theirs, platform) === norm;
  }).map((other) => other.id);
}

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROLES } from '@koda/contracts/entities/model';
import { EVENT_CATALOGUE } from '@koda/contracts/events';
import { SHORTCUT_CATALOGUE } from '@koda/contracts/shortcuts';
import { MAIN_STRINGS_EN, MAIN_STRINGS_PT_BR } from '../../src/main/strings-table';

/**
 * Every message key the Core emits has a string in both locales (L00 §4.5, AGENTS.md rule 7).
 * The Core's keys are read from its source: the `…Key: '<key>'` properties of report rows, events
 * and host-bridge calls, `[{ key: '<key>' }]` message lists and `confirm('<title>', '<detail>')`
 * calls. Template keys must be listed in `TEMPLATES` with their expansions, so a new template
 * fails here until it is. Keys the Core hands to main (native dialogs) must also be in main's
 * own table, worded as in the renderer.
 */

const ROOT = resolve(import.meta.dirname, '../..');
const LOCALES = ['en', 'pt-BR'] as const;
type Locale = (typeof LOCALES)[number];
type Tree = Record<string, unknown>;

const KEY_PROPS = '(?:labelKey|errorKey|detailKey|titleKey|bodyKey|purposeKey|messageKey)';
const LITERAL_KEY = new RegExp(`${KEY_PROPS}\\s*:\\s*'([^']+)'`, 'g');
const LIST_KEY = /\[\{\s*key:\s*'([^']+)'/g;
const CONFIRM_LITERAL = /confirm\(\s*'([^']+)',\s*'([^']+)'/g;
const TEMPLATE_KEY = new RegExp(`${KEY_PROPS}\\s*:\\s*\`([^\`]+)\``, 'g');
const CONFIRM_TEMPLATE = /confirm\(\s*`([^`]+)`,\s*`([^`]+)`/g;
/** Files that hand their keys to main through the host bridge. */
const HOST_CALL = /(?:bridge|host)\.call\('os\.(?:confirm|pick\w+)'|confirm\(/;

const STORAGE_CONFIRMS = ['restore', 'delete_backup', 'export', 'import', 'wipe'];
/** What a request can ask: with the name of a thing, or without one (L25 §5.2.2). */
const NAMED_ASKS = [
  ...['run', 'change', 'delete', 'read', 'open', 'send', 'fill', 'tool'],
  ...['egress', 'skill.write', 'instructions.write'],
];
const PLAIN_ASKS = [
  ...['screen', 'agents', 'channel', 'invite', 'limit', 'budget'],
  ...['memory.write', 'memory.delete', 'remote_call', 'outcome_unknown'],
];
const HELD_ITEM_REASONS = [
  'credentials',
  'runtime-unavailable',
  'storage',
  'budget',
  'usage-limit',
];
const TEAM_ROWS = ['agent', 'about', 'instructions', 'channel', 'members', 'lead', 'invite'];
const TEMPLATES: Record<string, string[]> = {
  'approval.team.${labelKey}': TEAM_ROWS.map((row) => `approval.team.${row}`),
  'inbox.decision.${asked}': [...NAMED_ASKS, ...PLAIN_ASKS].map((ask) => `inbox.decision.${ask}`),
  // A device says it without the name, also for several requests.
  'inbox.decision.${asked}_any': [...NAMED_ASKS, 'many'].map((ask) => `inbox.decision.${ask}_any`),
  'inbox.run_held.${reason}': HELD_ITEM_REASONS.map((reason) => `inbox.run_held.${reason}`),
  'inbox.budget_warned.${scope}': ['run', 'agent-day', 'workspace-month'].map(
    (scope) => `inbox.budget_warned.${scope}`,
  ),
  'inbox.budget_reached.${scope}': ['agent-day', 'workspace-month'].map(
    (scope) => `inbox.budget_reached.${scope}`,
  ),
  'inbox.embedding_paused.${reason}': ['confirm', 'budget'].map(
    (reason) => `inbox.embedding_paused.${reason}`,
  ),
  'inbox.host_install_waiting.${waiting}': [
    ...['install', 'update', 'pause', 'resume', 'uninstall'],
  ].map((waiting) => `inbox.host_install_waiting.${waiting}`),
  'inbox.usage_mirror_flagged.${reason}': ['model_not_in_bundle', 'cost_mismatch'].map(
    (reason) => `inbox.usage_mirror_flagged.${reason}`,
  ),
  'inbox.defaults_changed.${role}': ROLES.map((role) => `inbox.defaults_changed.${role}`),
  'inbox.defaults_cleared.${role}': ROLES.map((role) => `inbox.defaults_cleared.${role}`),
  'settings.chooseFolder.${input.purpose}': ['workspace', 'worktrees', 'projects'].map(
    (purpose) => `settings.chooseFolder.${purpose}`,
  ),
  'storage.confirm.${action}.title': STORAGE_CONFIRMS.map((a) => `storage.confirm.${a}.title`),
  'storage.confirm.${action}.detail': STORAGE_CONFIRMS.map((a) => `storage.confirm.${a}.detail`),
  'secrets.${action}.confirm_title': ['reveal', 'copy'].map((a) => `secrets.${a}.confirm_title`),
  'secrets.${action}.confirm_detail': ['reveal', 'copy'].map((a) => `secrets.${a}.confirm_detail`),
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

interface Found {
  key: string;
  file: string;
  host: boolean;
}

function coreKeys(): { found: Found[]; unknownTemplates: string[] } {
  const found: Found[] = [];
  const unknownTemplates: string[] = [];
  for (const path of sourceFiles(join(ROOT, 'src/core'))) {
    const source = readFileSync(path, 'utf8');
    const file = relative(ROOT, path);
    const host = HOST_CALL.test(source);
    const add = (key: string | undefined) => {
      if (key) found.push({ key, file, host });
    };
    for (const match of source.matchAll(LITERAL_KEY)) add(match[1]);
    for (const match of source.matchAll(LIST_KEY)) add(match[1]);
    for (const match of source.matchAll(CONFIRM_LITERAL)) {
      add(match[1]);
      add(match[2]);
    }
    const templates = [
      ...[...source.matchAll(TEMPLATE_KEY)].map((match) => match[1]),
      ...[...source.matchAll(CONFIRM_TEMPLATE)].flatMap((match) => [match[1], match[2]]),
    ];
    for (const template of templates) {
      if (template === undefined) continue;
      const expansions = TEMPLATES[template];
      if (!expansions) unknownTemplates.push(`${file}: ${template}`);
      else for (const key of expansions) add(key);
    }
  }
  return { found, unknownTemplates };
}

function readJson(path: string): Tree {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Tree;
}

function lookup(tree: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null ? (node as Tree)[part] : undefined,
      tree,
    );
}

/** Namespaces as `initI18n` registers them: `common`, `errors` and one per feature folder. */
function bundles(locale: Locale): { common: Tree; errors: Tree; features: Map<string, Tree> } {
  const shared = 'src/renderer/src/shared/i18n';
  const featuresDir = join(ROOT, 'src/renderer/src/features');
  const features = new Map<string, Tree>();
  for (const entry of readdirSync(featuresDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join('src/renderer/src/features', entry.name, 'i18n', `${locale}.json`);
    try {
      features.set(entry.name, readJson(path));
    } catch {
      // a feature without strings
    }
  }
  return {
    common: readJson(`${shared}/locales/${locale}.json`),
    errors: readJson(`${shared}/errors/${locale}.json`),
    features,
  };
}

/** A key resolves in `common`, `errors`, a feature namespace, or `<namespace>.<rest>`. */
function resolveKey(locale: Locale, key: string): string | undefined {
  const { common, errors, features } = bundles(locale);
  const [head = '', ...rest] = key.split('.');
  const candidates = [lookup(common, key), lookup(errors, key)];
  for (const [name, tree] of features) {
    candidates.push(lookup(tree, key));
    if (name === head) candidates.push(lookup(tree, rest.join('.')));
  }
  const text = candidates.find((value): value is string => typeof value === 'string');
  return text?.trim() ? text : undefined;
}

describe('message keys the Core emits', () => {
  const { found, unknownTemplates } = coreKeys();

  it('reads a meaningful set of keys from the Core source', () => {
    const keys = new Set(found.map((entry) => entry.key));
    expect(keys.size).toBeGreaterThan(20);
    expect(keys).toContain('storage.wipe.interrupted');
    expect(keys).toContain('vault.reset.confirm_title');
  });

  it('lists every template key with its expansions', () => {
    expect(unknownTemplates).toEqual([]);
  });

  it.each(LOCALES)('every Core key has a non-empty string in %s', (locale) => {
    const missing = found
      .filter((entry) => resolveKey(locale, entry.key) === undefined)
      .map((entry) => `${entry.file}: ${entry.key}`);
    expect(missing).toEqual([]);
  });

  it.each(LOCALES)('every shortcut label key has a string in %s', (locale) => {
    const missing = SHORTCUT_CATALOGUE.map((spec) => spec.labelKey).filter(
      (key) => resolveKey(locale, key) === undefined,
    );
    expect(missing).toEqual([]);
  });

  it('every key the Core hands to main (native dialogs) is in main’s table', () => {
    const hostKeys = new Set(found.filter((entry) => entry.host).map((entry) => entry.key));
    expect(hostKeys).toContain('storage.confirm.restore.title');
    expect(hostKeys).toContain('settings.chooseFolder.workspace');
    const table: Record<string, string> = MAIN_STRINGS_EN;
    expect([...hostKeys].filter((key) => !Object.hasOwn(table, key))).toEqual([]);
  });
});

describe('main’s strings', () => {
  const tables: Record<Locale, Record<string, string>> = {
    en: MAIN_STRINGS_EN,
    'pt-BR': MAIN_STRINGS_PT_BR,
  };

  it.each(LOCALES)('equal the renderer’s wording in %s', (locale) => {
    const differ = Object.entries(tables[locale]).filter(([key, text]) => {
      const renderer = resolveKey(locale, key)?.replace(/\{\{(\w+)\}\}/g, '{$1}');
      return renderer !== text;
    });
    expect(differ.map(([key]) => key)).toEqual([]);
  });

  it('are translated, not copied', () => {
    const same = Object.keys(MAIN_STRINGS_EN).filter(
      (key) => tables.en[key] === tables['pt-BR'][key],
    );
    expect(same).toEqual([]);
  });
});

describe('the security log (L03 §5.12, §9)', () => {
  const settings = (locale: Locale) =>
    JSON.parse(
      readFileSync(join(ROOT, `src/renderer/src/features/settings/i18n/${locale}.json`), 'utf8'),
    ) as { securityLog: { event: Record<string, Tree> } };

  it.each(LOCALES)('has a title for every event of the audit, and no other, in %s', (locale) => {
    const audited = Object.entries(EVENT_CATALOGUE)
      .filter(([, event]) => 'audit' in event && event.audit)
      .map(([name]) => name);
    expect(audited).toContain('vault.unlock_failed');
    const titled = Object.entries(settings(locale).securityLog.event).flatMap(([group, names]) =>
      Object.keys(names).map((name) => `${group}.${name}`),
    );
    expect(titled.sort()).toEqual(audited.sort());
  });
});

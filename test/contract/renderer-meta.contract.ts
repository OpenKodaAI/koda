import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveMeta } from '@koda/contracts/procedure-meta';
import { contract, meta } from '@koda/contracts/rpc';
import {
  SETTINGS_REGISTRY,
  SETTINGS_REGISTRY_VERSION,
  resolveDefault,
  type DefaultEnv,
  type SettingKey,
} from '@koda/contracts/settings';
import { loadMockCore } from './transport';

const ROOT = resolve(import.meta.dirname, '../..');

/** What the suites read from `services/procedures.ts` (renderer code, loaded by path). */
interface ProceduresModule {
  PROCEDURES: Record<
    string,
    {
      kind: string;
      sensitive: boolean;
      topics?: (input: Record<string, unknown>) => readonly string[];
    }
  >;
}

async function loadProcedures(): Promise<ProceduresModule> {
  const path = resolve(ROOT, 'src/renderer/src/services/procedures.ts');
  return (await import(/* @vite-ignore */ path)) as ProceduresModule;
}

const AGENT = 'agt_01JM0CK0000000000000000001';
const SAMPLES: Record<string, unknown>[] = [
  {},
  { id: AGENT },
  { id: 'cnv_01JM0CK0000000000000000002' },
  { agentId: AGENT },
  { id: 'inb_01JM0CK0000000000000000003' },
  { q: 'nova' },
];

/** The sample inputs the procedure's input schema accepts (topics see parsed input only). */
function validSamples(path: string): Record<string, unknown>[] {
  let node: unknown = contract;
  for (const segment of path.split('.')) node = (node as Record<string, unknown>)[segment];
  const schema = (
    node as { '~orpc': { inputSchema: { safeParse(v: unknown): { success: boolean } } } }
  )['~orpc'].inputSchema;
  return SAMPLES.filter((sample) => schema.safeParse(sample).success);
}

describe('renderer procedure metadata (L30 §5.6)', () => {
  it('covers every contract procedure with the same kind and sensitivity', async () => {
    const { PROCEDURES } = await loadProcedures();
    expect(Object.keys(PROCEDURES).sort()).toEqual(Object.keys(meta).sort());
    for (const [path, raw] of Object.entries(meta)) {
      const entry = resolveMeta(raw);
      expect(PROCEDURES[path]?.kind, path).toBe(entry.kind);
      expect(PROCEDURES[path]?.sensitive, path).toBe(entry.sensitive);
    }
  });

  it('L30 AC 25: query topics equal the contract topics for sample inputs', async () => {
    const { PROCEDURES } = await loadProcedures();
    const compared = new Set<string>();
    for (const [path, raw] of Object.entries(meta)) {
      const entry = resolveMeta(raw);
      if (entry.kind !== 'query') continue;
      for (const input of validSamples(path)) {
        compared.add(path);
        const contractTopics = entry.topics(input as never);
        const rendererTopics = PROCEDURES[path]?.topics?.(input) ?? [];
        expect([...rendererTopics], `${path} ${JSON.stringify(input)}`).toEqual([
          ...contractTopics,
        ]);
      }
    }
    expect([...compared]).toEqual(
      expect.arrayContaining(['agents.get', 'conversations.get', 'agents.list', 'settings.all']),
    );
  });
});

describe('mock settings snapshot (L30 §5.2)', () => {
  it('matches the settings registry: keys, scopes, resolved defaults and version', async () => {
    const mock = await loadMockCore();
    const env = mock.MOCK_SETTINGS_ENV as unknown as DefaultEnv;
    expect(mock.MOCK_SETTINGS_REGISTRY_VERSION).toBe(SETTINGS_REGISTRY_VERSION);
    expect(Object.keys(mock.MOCK_SETTING_DEFAULTS).sort()).toEqual(
      Object.keys(SETTINGS_REGISTRY).sort(),
    );
    for (const key of Object.keys(SETTINGS_REGISTRY) as SettingKey[]) {
      const snapshot = mock.MOCK_SETTING_DEFAULTS[key];
      expect(snapshot?.scope, key).toBe(SETTINGS_REGISTRY[key].scope);
      expect(snapshot?.default, key).toEqual(resolveDefault(key, env));
    }
  });
});

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(js|mjs|html)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

async function bundleHas(dir: string, needle: string): Promise<boolean> {
  for (const file of await filesUnder(dir)) {
    if ((await readFile(file, 'utf8')).includes(needle)) return true;
  }
  return false;
}

const WEB = resolve(ROOT, 'dist-web');
const DESKTOP = resolve(ROOT, 'out/renderer');
const PWA = resolve(ROOT, 'dist-pwa');

/**
 * Bundle checks (L28 §5.4, L30 §10 #1): run after `build` / `build:web` (CI). A bundle that was not
 * built is skipped; the desktop check also needs the coordinator's `__KODA_TARGET__` define.
 */
describe('bundle checks (L30 §5.12)', () => {
  it.skipIf(!existsSync(WEB))(
    'L30 AC 1: the web bundle has the sentinel and no ZodError',
    async () => {
      const mock = await loadMockCore();
      expect(await bundleHas(WEB, mock.KODA_MOCK_CORE_SENTINEL)).toBe(true);
      expect(await bundleHas(WEB, 'ZodError')).toBe(false);
    },
  );

  for (const [name, dir] of [
    ['desktop', DESKTOP],
    ['PWA', PWA],
  ] as const) {
    it.skipIf(!existsSync(dir))(
      `L30 AC 1: the ${name} renderer bundle has no sentinel and no ZodError`,
      async () => {
        const mock = await loadMockCore();
        expect(await bundleHas(dir, mock.KODA_MOCK_CORE_SENTINEL)).toBe(false);
        expect(await bundleHas(dir, 'ZodError')).toBe(false);
      },
    );
  }
});

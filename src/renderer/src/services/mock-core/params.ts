import type { MockSeedName } from './seed';
import { UPDATE_STARTS, type MockUpdateStart } from './updates/state';

/** The mock Core's startup parameters (L30 §5.2), read once at boot. */
export interface MockParams {
  live: boolean;
  seed: MockSeedName;
  /** Added before every query and command result, 0–5 000 ms. */
  latencyMs: number;
  /** Procedures that fail `core.unavailable`. */
  failPaths: ReadonlySet<string>;
  /** `?fail=core`: the connection never opens (banner e2e). */
  failCore: boolean;
  /** `?theme=` and `?lang=`, written into the mock's settings. */
  theme?: 'dark' | 'light' | 'system';
  locale?: 'en' | 'pt-BR';
  /**
   * `?vault=`: the vault's state at start (L03 §4.1). `locked` has the passphrase
   * `MOCK_PASSPHRASE`; `unreadable` lost the key of this computer and has it as recovery.
   */
  vault?: MockVaultStart;
  /** `?imported=1`: the workspace came from an archive and has a report of it (L02 §5.10). */
  imported?: boolean;
  /** `?wiped=1`: "Delete everything" made this workspace, and left some things (L02 §5.11). */
  wiped?: boolean;
  /** `?update=`: what the updater found. Without it the mock is a build of the source (off). */
  update?: MockUpdateStart;
  /** `?safe=1`: the Core runs in safe mode (L01 §5.3). */
  safeMode?: boolean;
  /** `?skip=`: states that the mock leaves out. Only a build with the test hooks reads it. */
  skips?: ReadonlySet<string>;
}

const VAULT_STARTS = ['uninitialized', 'unavailable', 'locked', 'unreadable'] as const;
export type MockVaultStart = (typeof VAULT_STARTS)[number];

export const MOCK_MAX_LATENCY_MS = 5_000;

export function parseMockParams(params: URLSearchParams): MockParams {
  const latency = Number(params.get('latency') ?? '0');
  const fail = (params.get('fail') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const theme = params.get('theme');
  const lang = params.get('lang');
  const vault = VAULT_STARTS.find((state) => state === params.get('vault'));
  const update = UPDATE_STARTS.find((start) => start === params.get('update'));
  return {
    live: params.get('live') !== 'off',
    seed: params.get('seed') === 'empty' ? 'empty' : 'default',
    latencyMs: Number.isFinite(latency)
      ? Math.min(MOCK_MAX_LATENCY_MS, Math.max(0, Math.round(latency)))
      : 0,
    failPaths: new Set(fail.filter((part) => part !== 'core')),
    failCore: fail.includes('core'),
    ...(theme === 'dark' || theme === 'light' || theme === 'system' ? { theme } : {}),
    ...(lang === 'en' || lang === 'pt-BR' ? { locale: lang } : {}),
    ...(vault ? { vault } : {}),
    ...(params.get('imported') === '1' ? { imported: true } : {}),
    ...(params.get('wiped') === '1' ? { wiped: true } : {}),
    ...(update ? { update } : {}),
    ...(params.get('safe') === '1' ? { safeMode: true } : {}),
    ...(__KODA_TEST_HOOKS__ && params.has('skip')
      ? { skips: new Set((params.get('skip') ?? '').split(',')) }
      : {}),
  };
}

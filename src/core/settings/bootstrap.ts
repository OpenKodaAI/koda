import { LocaleSchema, type Locale } from '@koda/contracts/entities/settings';
import { parseBridgeResult } from '@koda/contracts/host-bridge';
import type { Logger } from '../kernel';
import type { Db, KernelMeta } from '../db';
import type { GitConfig, HostCalls, OsUser } from './ports';
import { initialProfile, type ProfileStore } from './profile';
import type { EnvBase } from './values';

/** `kernel_meta` key pinning the desktop's first-run `locale` (the `agentLocale` default, §5.1). */
export const FIRST_RUN_LOCALE_META = 'settings.firstRunLocale';
/** The language of the system at the last start: the default of `locale` for a module that cannot wait. */
export const SYSTEM_LOCALE_META = 'settings.systemLocale';

export interface BootstrapDeps {
  db: Db;
  meta: KernelMeta;
  logger: Logger;
  host: HostCalls;
  osUser: OsUser;
  gitConfig: GitConfig;
  platform: string;
  profiles: ProfileStore;
}

/** `app.getPreferredSystemLanguages()[0]`: `pt*` → `pt-BR`, else `en` (§5.1 `locale`). */
function systemLocale(languages: readonly string[]): Locale {
  return languages[0]?.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en';
}

/**
 * What only main knows (`os.environment`, L01 §3.6). A headless Core, or a failing or malformed
 * answer, gives `en` and no reduced motion (the contract's documented fallback).
 */
async function osEnvironment(
  host: HostCalls,
  logger: Logger,
): Promise<{ systemLanguages: string[]; reducedMotion: boolean }> {
  try {
    const parsed = parseBridgeResult(
      'core-to-main',
      'os.environment',
      await host.call('os.environment', {}),
    );
    if (parsed.success) return parsed.data;
    logger.warn('os.environment answer rejected');
  } catch (error) {
    logger.debug('os.environment unavailable', { error });
  }
  return { systemLanguages: [], reducedMotion: false };
}

/**
 * Runs once per Core (memoised): reads the OS account and environment and, on the first boot,
 * creates the profile row (§5.3) and pins the first-run locale. Every read waits for it, so no
 * value is answered from a half-known machine.
 */
export function createBootstrap(deps: BootstrapDeps): () => Promise<EnvBase> {
  let pending: Promise<EnvBase> | undefined;
  const run = async (): Promise<EnvBase> => {
    const [os, environment] = await Promise.all([
      deps.osUser.info(),
      osEnvironment(deps.host, deps.logger),
    ]);
    const initial = deps.profiles.get() ? undefined : await initialProfile(deps.gitConfig, os);
    const pinned = LocaleSchema.safeParse(deps.meta.get(FIRST_RUN_LOCALE_META));
    const system = systemLocale(environment.systemLanguages);
    const firstRunLocale = pinned.success ? pinned.data : system;
    const moved = deps.meta.get(SYSTEM_LOCALE_META) !== system;
    if (initial || !pinned.success || moved) {
      deps.db.write((tx) => {
        if (initial) deps.profiles.insert(tx, initial);
        if (!pinned.success) deps.meta.set(tx, FIRST_RUN_LOCALE_META, firstRunLocale);
        if (moved) deps.meta.set(tx, SYSTEM_LOCALE_META, system);
      });
    }
    return {
      homeDir: os.homeDir,
      pathSeparator: deps.platform === 'win32' ? '\\' : '/',
      systemLanguages: environment.systemLanguages,
      osReducedMotion: environment.reducedMotion,
      firstRunLocale,
    };
  };
  return () => {
    pending ??= run().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

import { selectBaseEnvironment } from '@koda/contracts/security/child-env';

/**
 * Where a process of Electron on Windows finds the handler that writes its dump (L29 §5.9, R5779).
 * The other systems hand it over as an open file. What the Core starts never gets the name.
 */
export const crashHandler = (platform: NodeJS.Platform): string[] =>
  platform === 'win32' ? ['CHROME_CRASHPAD_PIPE_NAME'] : [];

/**
 * The trusted desktop Core must authenticate its own proxy tunnels (L03 §5.11). It removes
 * proxy userinfo when building the separate environments for its children (§5.5).
 */
export function desktopCoreEnvironment(
  source: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  testHooks = __KODA_TEST_HOOKS__,
): Record<string, string> {
  // The Core hands the first to a headed browser and to nothing else (R4499). The second says that
  // this is a Wayland session (L23 §5.4).
  const names = crashHandler(platform);
  if (platform === 'linux') names.push('XAUTHORITY', 'XDG_SESSION_TYPE');
  // Tests can exercise the release policy. A caller cannot opt a release build into test hooks.
  if (__KODA_TEST_HOOKS__ && testHooks) {
    names.push('KODA_TEST_PROVIDER_BASE', 'KODA_FAULTS', 'KODA_PERF_STRICT');
    if (platform === 'darwin') names.push('CFFIXED_USER_HOME');
  }

  return selectBaseEnvironment(source, platform, names);
}

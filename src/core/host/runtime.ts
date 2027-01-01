import { disclaimer } from './disclaimer';
import { resolveRuntimeHelper, resolveWinsup } from './runtime-helper';
import { appendFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  createIdGenerator,
  createLogger,
  dataDirLayout,
  ensureDataDir,
  loadCoreConfig,
  onTimerError,
  realClock,
  realFolder,
  streamSink,
  type CoreConfig,
  type HostArgs,
  type LogSink,
  type Logger,
} from '../kernel';
import { faultsFromEnv } from '../kernel/faults';
import { clockFromSocket } from './test-clock';
import {
  buildChildEnv,
  inheritedEnvironment,
  createSecretRedactor,
  environmentsOfUser,
  secretLogRedactor,
} from '../api';
import type { CoreNetwork, CorePorts, OsUser } from '../api';
import { processProbe } from './perf-probe';

/** The name of the OS account. The system may know none for its number, as in some containers. */
export function accountName(read: () => { username: string } = userInfo): string {
  try {
    return read().username;
  } catch {
    return '';
  }
}

/**
 * The OS account from `os.userInfo()`. The platform full-name lookup of L26 §5.3 is P5's; until
 * then the full name is unknown.
 */
export function systemUser(home: string = homedir()): OsUser {
  const homeDir = realFolder(home);
  const username = accountName();
  return { homeDir, username, info: () => Promise.resolve({ username, fullName: null, homeDir }) };
}

/**
 * `logs/core-YYYY-MM-DD.jsonl` (L01 §2), the day taken from each record's own `at` (UTC), so a
 * Core that runs past midnight writes the next day's file. Synchronous appends so nothing is lost
 * on the explicit `process.exit` of a utility process.
 */
export function dailyFileSink(
  dir: string,
  append: (file: string, line: string) => void = (file, line) =>
    appendFileSync(file, line, { mode: 0o600 }),
): LogSink {
  return (record) => {
    append(join(dir, `core-${record.at.slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`);
  };
}

/**
 * Network settings from the Core's environment: `HTTPS_PROXY`/`NO_PROXY` (either case), and in
 * test builds only `KODA_TEST_PROVIDER_BASE` (L28 §5.3), which points every brand at the fake
 * provider server.
 */
export function networkFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  testHooks: boolean = __KODA_TEST_HOOKS__,
): CoreNetwork {
  const nonEmpty = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);
  const testBase = testHooks ? nonEmpty(env['KODA_TEST_PROVIDER_BASE']) : undefined;
  return {
    proxy: {
      httpsProxy: nonEmpty(env['HTTPS_PROXY']) ?? nonEmpty(env['https_proxy']),
      noProxy: nonEmpty(env['NO_PROXY']) ?? nonEmpty(env['no_proxy']),
    },
    ...(testBase === undefined ? {} : { testProviderBase: testBase }),
  };
}

export function testCodeFixture(
  args: HostArgs,
  env: Readonly<NodeJS.ProcessEnv>,
  home: string,
): Pick<CorePorts, 'testCodeHome' | 'runtimeHost'> {
  if (
    !__KODA_TEST_HOOKS__ ||
    args.command !== 'serve' ||
    args.config.flavour !== 'headless' ||
    !args.serve.devAttach ||
    env['KODA_TEST_HOOKS'] !== '1' ||
    env['KODA_TEST_CODE_PICKER'] !== '1'
  )
    return {};
  if (!relative(home, args.config.dataDir) || relative(dirname(home), dirname(args.config.dataDir)))
    return {};
  // The peer review uses an absolute executable. No vendor directory or login shell is searched.
  return {
    testCodeHome: home,
    runtimeHost: { discovery: 'path', env: { HOME: home, USERPROFILE: home, PATH: '' } },
  };
}

/** Production ports shared by both hosts: real clock, ULIDs, logs to stderr and the data dir. */
export function productionPorts(
  argv: string[],
  loaded?: CoreConfig,
  env: NodeJS.ProcessEnv = process.env,
): {
  config: CoreConfig;
  ports: CorePorts;
  logger: Logger;
} {
  const given =
    loaded ??
    loadCoreConfig(argv, {
      platform: process.platform,
      home: homedir(),
      env,
    });
  const config = { ...given, dataDir: realFolder(given.dataDir) };
  const layout = dataDirLayout(config.dataDir);
  ensureDataDir(layout);
  const sinks: LogSink[] = [dailyFileSink(layout.logs), streamSink(process.stderr)];
  // L03 §5.6: the vault's redactor masks every line of this process, the Core's and the host's.
  const redactor = createSecretRedactor();
  const logger = createLogger({
    clock: realClock,
    sinks,
    level: config.logLevel,
    bindings: { pid: process.pid },
    redact: secretLogRedactor(redactor),
  });
  onTimerError((error) => logger.error('timer callback failed', { error }));
  const electron = process.versions['electron'];
  const winsup = resolveWinsup();
  const uid = process.getuid?.();
  const steered = env['KODA_TEST_CLOCK'];
  const clock =
    __KODA_TEST_HOOKS__ && env['KODA_TEST_HOOKS'] === '1' && steered
      ? clockFromSocket(steered).clock
      : realClock;
  const ports: CorePorts = {
    clock,
    ids: createIdGenerator(clock),
    logger,
    runtime: {
      platform: process.platform,
      node: process.versions.node,
      ...(electron ? { electron } : {}),
      arch: process.arch,
    },
    osUser: systemUser(),
    ...processProbe(env),
    redactor,
    network: networkFromEnv(env),
    ...(process.platform === 'linux' && env['XAUTHORITY'] ? { xAuthority: env['XAUTHORITY'] } : {}),
    // The other systems have no driver of Koda for the screen of a host yet (R4476).
    ...(process.platform === 'linux' && uid !== undefined
      ? { environments: () => environmentsOfUser(uid) }
      : {}),
    ...disclaimer(process.platform, process.execPath, electron !== undefined),
    ...(winsup === undefined ? {} : { winsup }),
    ...(__KODA_TEST_HOOKS__ && (env['KODA_TEST_HOOKS'] === '1' || env['KODA_TEST_PROVIDER_BASE'])
      ? {}
      : {
          runtimeHost: {
            discovery: 'system',
            helper: resolveRuntimeHelper,
            env: buildChildEnv({
              source: env,
              platform: process.platform,
              consumer: 'agent-cli',
              redactor,
            }),
          },
        }),
    ...(__KODA_TEST_HOOKS__
      ? { faults: faultsFromEnv(env['KODA_FAULTS'], (code) => process.exit(code)) }
      : {}),
  };
  // Library probes may inherit the host environment. Only the dedicated host owns
  // this process, and it has consumed its private configuration before this point.
  const inherited = inheritedEnvironment({ source: env, platform: process.platform, redactor });
  for (const name of Object.keys(env)) {
    if (!Object.hasOwn(inherited, name)) delete env[name];
  }
  Object.assign(env, inherited);
  return { config, ports, logger };
}

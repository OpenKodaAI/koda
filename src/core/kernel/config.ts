import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { parseArgs } from 'node:util';
import * as z from 'zod';
import { KodaError } from '@koda/contracts/errors';
import { defaultHeadlessDataDir, type PlatformDirs } from './paths';

/** Why a Core runs in safe mode (L01 §3.5 `core.safe_mode_entered`). */
export type SafeModeReason = 'crash-loop' | 'user';

/** Everything the Core needs to know at boot (L01 §5.2 step 1). */
export interface CoreConfig {
  flavour: 'desktop' | 'headless';
  dataDir: string;
  coreEpoch: number;
  appVersion: string | undefined;
  safeMode: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /**
   * Git commit plus build number (L01 §3.3, L29), from `--build-id` or `KODA_BUILD_ID`. A build
   * that was not stamped reports `dev`. Absent = `dev`.
   */
  buildId?: string;
  /** Set on the Core of a host (L24b §2.6): the name of its desktop there. */
  hostNamespace?: string;
  /** `crash-loop` when main restarts a looping Core in safe mode, else `user`. Absent = `user`. */
  safeModeReason?: SafeModeReason;
}

/** `koda-core serve` options (L01 §5.13). */
export interface ServeOptions {
  /** Loopback by default; dev attach refuses any other address. */
  listen: { host: string; port: number };
  devAttach: boolean;
  /** Dev attach on a data dir without the development marker. */
  iKnow: boolean;
  /** The only `Origin` a dev-attach upgrade may come from. */
  devOrigin: string;
  /** The Core of a host (L24b §5.13): where its desktop finds it. */
  link?: LinkOptions;
}

export interface LinkOptions {
  /** `run/core.sock` of the namespace. The pid file and `core.port` stand next to it. */
  socket: string;
  /** A TCP port on the loopback instead, for a host whose sshd does not forward to a socket. */
  loopback: boolean;
  /** Returns when the Core listens, and leaves it running. */
  detach: boolean;
}

/**
 * What a host entry runs: `serve`, `version`, `vault <init|change-passphrase>` (L03 §5.1), or the
 * M0 one-shot `info` (no command).
 */
export type HostCommand = 'serve' | 'version' | 'vault' | 'info';

export interface HostArgs {
  command: HostCommand;
  /** The positional arguments, the command first (`['vault', 'init']`). */
  positionals: string[];
  config: CoreConfig;
  serve: ServeOptions;
}

export const DEFAULT_LISTEN = { host: '127.0.0.1', port: 7317 } as const;
export const DEFAULT_DEV_ORIGIN = 'http://localhost:5173';

const ConfigSchema = z.object({
  flavour: z.enum(['desktop', 'headless']),
  dataDir: z.string().min(1),
  coreEpoch: z.coerce.number().int().min(1),
  appVersion: z.string().min(1).optional(),
  safeMode: z.boolean(),
  safeModeReason: z.enum(['crash-loop', 'user']),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']),
  buildId: z
    .string()
    .regex(/^[A-Za-z0-9._+-]{1,128}$/)
    .optional(),
});

const ListenSchema = z.string().regex(/^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/);
/** `hosts.namespace` (L24b §2.1). */
const NamespaceSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const OriginSchema = z.url().refine((url) => new URL(url).origin === url, 'not an origin');

function invalid(detail: string): KodaError {
  return new KodaError('core.invalid_config', { detail });
}

/**
 * The namespace is a folder of the host (`~/.koda/n/<namespace>/data`), so the data folder names it
 * and no second argument can say something else.
 */
function parseLink(
  dataDir: string,
  values: { socket?: string | undefined; loopback: boolean; detach: boolean },
): { namespace: string; link: LinkOptions } | undefined {
  const { socket, loopback, detach } = values;
  if (socket === undefined) {
    if (loopback || detach) throw invalid('invalid: socket');
    return undefined;
  }
  const namespace = basename(dirname(dataDir));
  if (
    !isAbsolute(dataDir) ||
    basename(dataDir) !== 'data' ||
    !NamespaceSchema.safeParse(namespace).success
  )
    throw invalid('invalid: data-dir');
  if (normalize(socket) !== join(dirname(dataDir), 'run', 'core.sock'))
    throw invalid('invalid: socket');
  return { namespace, link: { socket, loopback, detach } };
}

function parseListen(value: string | undefined, devServer: boolean): ServeOptions['listen'] {
  if (value === undefined) return { ...DEFAULT_LISTEN };
  if (!ListenSchema.safeParse(value).success) throw invalid('invalid: listen');
  const cut = value.lastIndexOf(':');
  const host = value.slice(0, cut).replace(/^\[(.*)\]$/, '$1');
  const port = Number(value.slice(cut + 1));
  if (port === 0 && devServer && host === DEFAULT_LISTEN.host) return { host, port };
  if (port < 1 || port > 65_535) throw invalid('invalid: listen');
  return { host, port };
}

const COMMANDS: readonly HostCommand[] = ['serve', 'version', 'vault', 'info'];

function parseCommand(positionals: string[]): Pick<HostArgs, 'command' | 'positionals'> {
  const command = (positionals[0] ?? 'info') as HostCommand;
  // `vault` takes its sub-command (checked by the vault CLI); every other command stands alone.
  const most = command === 'vault' ? 2 : 1;
  if (!COMMANDS.includes(command) || positionals.length > most) throw invalid('unknown command');
  return { command, positionals: positionals.length > 0 ? positionals : [command] };
}

/**
 * Reads argv and env for a host entry. `--data-dir` wins over `KODA_DATA_DIR`, which wins over
 * the headless default. The desktop flavour always receives `--data-dir` from main (which decides
 * whether the env override applies, L02 §5.1). Fails with `core.invalid_config` (exit 2).
 */
export function loadHostArgs(argv: string[], dirs: PlatformDirs): HostArgs {
  let values;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        flavour: { type: 'string', default: 'headless' },
        'data-dir': { type: 'string' },
        // L01 §3.1: a headless Core starts at epoch 1; main passes its own count from 1.
        'core-epoch': { type: 'string', default: '1' },
        'app-version': { type: 'string' },
        'build-id': { type: 'string' },
        'safe-mode': { type: 'boolean', default: false },
        'safe-mode-reason': { type: 'string', default: 'user' },
        'log-level': { type: 'string', default: 'info' },
        listen: { type: 'string' },
        'dev-attach': { type: 'boolean', default: false },
        'i-know': { type: 'boolean', default: false },
        'dev-origin': { type: 'string', default: DEFAULT_DEV_ORIGIN },
        socket: { type: 'string' },
        loopback: { type: 'boolean', default: false },
        detach: { type: 'boolean', default: false },
      },
    }));
  } catch (error) {
    throw invalid((error as Error).message);
  }
  const command = parseCommand(positionals);
  const dataDir = values['data-dir'] ?? dirs.env['KODA_DATA_DIR'] ?? defaultHeadlessDataDir(dirs);
  const parsed = ConfigSchema.safeParse({
    flavour: values.flavour,
    dataDir,
    coreEpoch: values['core-epoch'],
    appVersion: values['app-version'],
    safeMode: values['safe-mode'],
    safeModeReason: values['safe-mode-reason'],
    logLevel: values['log-level'],
    buildId: values['build-id'] ?? dirs.env['KODA_BUILD_ID'],
  });
  if (!parsed.success) {
    const paths = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw invalid(`invalid: ${paths}`);
  }
  if (parsed.data.flavour === 'desktop' && values['data-dir'] === undefined) {
    throw invalid('desktop flavour needs --data-dir');
  }
  if (!OriginSchema.safeParse(values['dev-origin']).success) throw invalid('invalid: dev-origin');
  const { buildId, appVersion, ...rest } = parsed.data;
  const host = parseLink(rest.dataDir, values);
  const config: CoreConfig = {
    ...rest,
    appVersion,
    ...(host ? { hostNamespace: host.namespace } : {}),
    ...(buildId === undefined ? {} : { buildId }),
  };
  const serve: ServeOptions = {
    listen: parseListen(
      values.listen,
      command.command === 'serve' && config.flavour === 'headless' && values['dev-attach'],
    ),
    devAttach: values['dev-attach'],
    iKnow: values['i-know'],
    devOrigin: values['dev-origin'],
    ...(host ? { link: host.link } : {}),
  };
  return { ...command, config, serve };
}

/** The Core configuration alone (see `loadHostArgs`). */
export function loadCoreConfig(argv: string[], dirs: PlatformDirs): CoreConfig {
  return loadHostArgs(argv, dirs).config;
}

/**
 * The one thing about a crash that may leave the computer (L29 §5.9.2): an envelope of Sentry's
 * format, built from a closed list of facts. It is a builder and no redactor. Every value of it is
 * a word of this program, a number, or a name that has the form of one, and what does not is left
 * out. So no message, path, name of a person or content of a file has a way into it.
 *
 * Pure, no imports: the Core builds one for its own errors and main one for each minidump.
 */

export const CRASH_PROCESSES = ['main', 'core', 'renderer', 'gpu', 'utility', 'unknown'] as const;
export type CrashProcess = (typeof CRASH_PROCESSES)[number];

/** A place in a module of a crashed process, from its minidump. The path is where it was loaded. */
export interface NativeFrame {
  path: string;
  offset: number;
}

export type CrashFact =
  /** An error of JavaScript. `root` is the folder of the app, or the start of its addresses. */
  | { kind: 'error'; error: unknown; root: string }
  /** `program` is the path of the executable, from the same minidump. */
  | { kind: 'native'; code: number; program: string; frames: readonly NativeFrame[] };

export interface CrashReport {
  /** A ULID. */
  id: string;
  /** Unix milliseconds. */
  at: number;
  process: CrashProcess;
  /** Since the start of the process. Null: nobody knows. */
  uptimeMs: number | null;
  safeMode: boolean;
  build: {
    version: string;
    channel: string;
    track: string;
    contractVersion: string;
    schemaVersion: string | null;
  };
  system: {
    platform: string;
    /** `os.release()`. */
    release: string;
    arch: string;
    node: string;
    electron?: string | undefined;
  };
  fact: CrashFact;
}

/** The catalogue of the errors of Koda. Only a code in it is told. */
export type KnownCodes = Readonly<Record<string, unknown>>;

const FRAMES_MAX = 50;
const NAME_MAX = 120;
const UNKNOWN = 'unknown';
const VERSION = /^\d{1,6}(?:\.\d{1,6}){1,3}(?:-(?:alpha|beta|rc|dev|test|nightly)(?:\.\d{1,6})?)?$/;
const MIGRATION = /^\d{14}_[a-z0-9_]{1,64}$/;
/** Classes of errors of the language, of Node and of what Koda ships. Another one is an `Error`. */
const ERROR_NAMES = new Set([
  ...['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError'],
  ...['AggregateError', 'AssertionError', 'AbortError', 'TimeoutError', 'DOMException'],
  ...['KodaError', 'SqliteError', 'ZodError', 'ORPCError'],
]);

const word = (value: string, allowed: readonly string[]) =>
  allowed.includes(value) ? value : UNKNOWN;
const version = (value: string | null | undefined) =>
  value !== null && value !== undefined && VERSION.test(value) ? value : UNKNOWN;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** The 128 bits of a ULID as Sentry writes an id. */
export function eventId(ulid: string): string {
  let bits = 0n;
  for (const char of ulid.toUpperCase())
    bits = bits * 32n + BigInt(Math.max(0, CROCKFORD.indexOf(char)));
  return (bits & ((1n << 128n) - 1n)).toString(16).padStart(32, '0');
}

/** The number of a release says more than its name: Darwin 24 is macOS 15, and Darwin 25 is 26. */
function systemName(platform: string, release: string): { name: string; version: string } {
  const [major = 0, , build = 0] = release.split('.').map((part) => Number.parseInt(part, 10) || 0);
  switch (platform) {
    case 'darwin':
      return { name: 'macOS', version: String(major >= 25 ? major + 1 : Math.max(0, major - 9)) };
    case 'win32':
      return { name: 'Windows', version: build >= 22_000 ? '11' : String(major) };
    case 'linux':
      return { name: 'Linux', version: String(major) };
    default:
      return { name: UNKNOWN, version: UNKNOWN };
  }
}

const UPTIMES = [
  [60_000, '<1m'],
  [600_000, '1-10m'],
  [3_600_000, '10-60m'],
  [28_800_000, '1-8h'],
  [86_400_000, '8-24h'],
] as const;
const uptime = (ms: number | null) =>
  ms === null || !(ms >= 0) ? UNKNOWN : (UPTIMES.find(([below]) => ms < below)?.[1] ?? '>24h');

type Frame = Record<string, string | number | boolean>;

/** `run`, `Object.run`, `new Store`. A name with anything else in it is not of this program. */
const FUNCTION = /^(?:new )?(?:[A-Za-z_$][\w$]*\.)*(?:<anonymous>|#?[A-Za-z_$][\w$]*)$/;
const INSIDE = /^(?:(?!\.\.?\/)[\w@.+-]+\/)*(?!\.\.?$)[\w@.+-]+$/;
const BUILT_IN = /^node:[a-z0-9_]+(?:\/[a-z0-9_-]+)*$/;
const PACKAGE = /(?:^|\/)node_modules\/((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)\/(?!.*\/node_modules\/)/;
const LINE = /^\s{2,8}at (?:async )?(?:(.+?) (?:\[as [^\]]*\] )?\()?(.+?):(\d+):(\d+)\)?$/;

/** A path with `/`, also from the address of a file. */
function pathOf(place: string): string {
  let path = place;
  if (place.startsWith('file://')) {
    try {
      path = decodeURIComponent(place.slice(7)).replace(/^\/([A-Za-z]:)/, '$1');
    } catch {
      return '';
    }
  }
  return path.replaceAll('\\', '/');
}

/**
 * V8 names a function by the text of the program. No function of Koda takes its name from data (a
 * computed key that holds a function would), so a name in the right form is one of the source.
 */
function frameOf(line: string, root: string): Frame | undefined {
  const match = line.length > 1_000 ? null : LINE.exec(line);
  if (!match) return undefined;
  const [, called = '<anonymous>', at = '', row = '', column = ''] = match;
  const name = FUNCTION.test(called) && called.length <= NAME_MAX ? called : '<anonymous>';
  if (BUILT_IN.test(at)) return { function: name, module: at, in_app: false };
  const file = pathOf(at);
  const base = pathOf(root).replace(/\/+$/, '');
  if (base === '' || !file.startsWith(`${base}/`)) return undefined;
  const inside = file.slice(base.length + 1);
  if (inside.length > 200 || !INSIDE.test(inside)) return undefined;
  const [, owner] = PACKAGE.exec(inside) ?? [];
  if (owner !== undefined) return { function: name, module: owner, in_app: false };
  if (inside.includes('node_modules')) return undefined;
  return {
    ...{ function: name, filename: inside, in_app: true },
    ...{ lineno: Number(row), colno: Number(column) },
  };
}

/** What `Error` writes before its message: `TypeError [ERR_X]: `. */
const HEAD = /^[A-Za-z_$][\w$]*(?: \[[A-Z0-9_]+\])?$/;

/**
 * The lines of the stack after its message. A message can hold lines that look like a stack, so it
 * is cut off by its own text, and a stack that does not start with its message has no frames.
 * A program that later cuts `message` at the end of a line would defeat this. Nothing here does.
 */
function traceOf(stack: string, message: string): string[] {
  const first = /^[^\n]*/.exec(stack)?.[0] ?? '';
  const start = message === '' ? -1 : stack.indexOf(message);
  // An error can get its message after it was made, as Zod does. Its stack has the class alone.
  if (start < 0) return HEAD.test(first) ? stack.slice(first.length + 1).split('\n') : [];
  if (!HEAD.test(stack.slice(0, start).replace(/: ?$/, ''))) return [];
  const rest = stack.slice(start + message.length);
  return rest.startsWith('\n') ? rest.slice(1).split('\n') : [];
}

const text = (value: unknown, name: string): string => {
  try {
    const found: unknown = (value as Record<string, unknown> | null)?.[name];
    return typeof found === 'string' ? found : '';
  } catch {
    return '';
  }
};

function errorOf(error: unknown, root: string, codes: KnownCodes) {
  const isError = error instanceof Error;
  const name = isError ? text(error, 'name') : '';
  const code = text(error, 'code');
  const frames = isError
    ? traceOf(text(error, 'stack'), text(error, 'message'))
        .map((line) => frameOf(line, root))
        .filter((frame) => frame !== undefined)
        .slice(0, FRAMES_MAX)
    : [];
  return {
    type: ERROR_NAMES.has(name) ? name : 'Error',
    ...(Object.hasOwn(codes, code) ? { value: code } : {}),
    frames,
  };
}

/** The folders of the systems. What is in them came with the system. */
const SYSTEM =
  /^(?:\/(?:usr\/)?lib(?:32|64)?\/|\/System\/|\/usr\/libexec\/|[A-Za-z]:\/Windows\/(?:System32|SysWOW64|WinSxS)\/|linux-(?:vdso|gate)\.so)/i;
const MODULE = /^[A-Za-z0-9_][A-Za-z0-9_.+() -]{0,79}$/;

/** What Electron puts next to its program, and the two folders where only the package writes. */
const SHIPPED =
  /^(?:(?:lib(?:ffmpeg|EGL|GLESv2|vk_swiftshader|vulkan)\.so(?:\.1)?|(?:ffmpeg|libEGL|libGLESv2|d3dcompiler_47|dxcompiler|dxil|vk_swiftshader|vulkan-1)\.dll)$|resources\/app\.asar\.unpacked\/|Contents\/(?:Frameworks|MacOS)\/)/;

/** A file of the app or of the system by its name. Another one belongs to the person. */
function moduleOf(path: string, program: string): string {
  const file = path.replaceAll('\\', '/');
  const main = program.replaceAll('\\', '/');
  if (file === main) return 'koda';
  const home = /^.*?\.app\//.exec(main)?.[0] ?? main.slice(0, main.lastIndexOf('/') + 1);
  const name = file.slice(file.lastIndexOf('/') + 1);
  const shipped = home.length > 1 && file.startsWith(home) && SHIPPED.test(file.slice(home.length));
  const known = (shipped || SYSTEM.test(file)) && !file.includes('/../');
  return known && MODULE.test(name) ? name : 'other';
}

const hex = (value: number) => `0x${Math.trunc(value).toString(16)}`;

function nativeOf({ code, program, frames }: Extract<CrashFact, { kind: 'native' }>) {
  return {
    type: `native_${hex(code >>> 0)}`,
    frames: frames.slice(0, FRAMES_MAX).map(({ path, offset }): Frame => {
      const module = moduleOf(path, program);
      const at = Number.isSafeInteger(offset) && offset >= 0 ? hex(offset) : UNKNOWN;
      return { function: `${module}+${at}`, module, in_app: module === 'koda' };
    }),
  };
}

/** The text of the envelope: a head, a head of the item and the item, a line each. */
export function buildCrashEnvelope(report: CrashReport, codes: KnownCodes): string {
  const { build, system, fact } = report;
  const id = eventId(report.id);
  const native = fact.kind === 'native';
  const { frames, ...exception } = native ? nativeOf(fact) : errorOf(fact.error, fact.root, codes);
  const channel = word(build.channel, ['stable', 'beta', 'dev']);
  const process = word(report.process, CRASH_PROCESSES);
  const event = {
    event_id: id,
    timestamp: Math.trunc(report.at) / 1_000,
    platform: native ? 'native' : 'node',
    level: 'fatal',
    release: `koda@${version(build.version)}`,
    environment: `${channel}-${word(build.track, ['signed', 'unsigned', 'dev'])}`,
    user: null,
    contexts: {
      os: systemName(system.platform, system.release),
      device: { arch: word(system.arch, ['x64', 'arm64']) },
      runtime: { name: 'node', version: version(system.node) },
      koda: {
        process,
        uptime: uptime(report.uptimeMs),
        ...(system.electron === undefined ? {} : { electron: version(system.electron) }),
      },
    },
    tags: {
      contractVersion: version(build.contractVersion),
      schemaVersion:
        build.schemaVersion !== null && MIGRATION.test(build.schemaVersion)
          ? build.schemaVersion
          : UNKNOWN,
      safeMode: report.safeMode ? 'true' : 'false',
      process,
    },
    exception: {
      values: [
        {
          ...exception,
          mechanism: { type: 'koda', handled: false },
          // The newest call is the last one there.
          ...(frames.length > 0 ? { stacktrace: { frames: [...frames].reverse() } } : {}),
        },
      ],
    },
  };
  const item = JSON.stringify(event);
  // Every character of it is ASCII, so its length in characters is its length in bytes.
  const head = { type: 'event', content_type: 'application/json', length: item.length };
  return `${JSON.stringify({ event_id: id })}\n${JSON.stringify(head)}\n${item}\n`;
}

/** Where the reports go: the address of the envelopes of a server that speaks Sentry's protocol. */
export interface CrashEndpoint {
  url: string;
  host: string;
  /** The public key of the project. It names it and lets nobody read. */
  key: string;
}

const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Reads a DSN (`https://<key>@<host>/<folder>/<project>`). Undefined for one that is not. */
export function parseDsn(dsn: string): CrashEndpoint | undefined {
  if (!URL.canParse(dsn)) return undefined;
  const { protocol, host, hostname, username, pathname } = new URL(dsn);
  if (protocol !== 'https:' && !(protocol === 'http:' && LOOPBACK.has(hostname))) return undefined;
  const path = /^((?:\/[\w.-]+)*)\/(\d{1,20})\/?$/.exec(pathname);
  if (!path || !/^[A-Za-z0-9]{1,128}$/.test(username)) return undefined;
  const [, folder = '', project = ''] = path;
  return {
    url: `${protocol}//${host}${folder}/api/${project}/envelope/`,
    ...{ host, key: username },
  };
}

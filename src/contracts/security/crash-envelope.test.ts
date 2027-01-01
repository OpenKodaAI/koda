import { describe, expect, it } from 'vitest';
import { ERROR_CATALOGUE, KodaError } from '../errors';
import {
  buildCrashEnvelope,
  CRASH_PROCESSES,
  eventId,
  parseDsn,
  type CrashReport,
  type NativeFrame,
} from './crash-envelope';

const ROOT = '/opt/Koda/resources/app.asar';
const HERE = `${ROOT}/out/main`;

const report = (over: Partial<CrashReport> = {}): CrashReport => ({
  id: '01K7W0M8Q0ABCDEFGHJKMNPQRS',
  at: 1_760_000_000_123,
  process: 'core',
  uptimeMs: 700_000,
  safeMode: false,
  build: {
    ...{ version: '1.4.0-beta.2', channel: 'beta', track: 'signed' },
    ...{ contractVersion: '0.12.0', schemaVersion: '20260101000000_core_kernel' },
  },
  system: {
    ...{ platform: 'linux', release: '6.8.0-31-generic', arch: 'x64' },
    ...{ node: '24.11.1', electron: '45.7.0' },
  },
  fact: { kind: 'error', error: new Error('no'), root: ROOT },
  ...over,
});

interface Read {
  head: Record<string, unknown>;
  item: { type: string; length: number };
  event: Record<string, unknown> & {
    exception: {
      values: [
        { type: string; value?: string; stacktrace?: { frames: Record<string, unknown>[] } },
      ];
    };
  };
}
/** Reads the envelope as a server does: the length says where the item ends. */
function read(envelope: string): Read {
  const [head = '', item = '', ...rest] = envelope.split('\n');
  const parsed = JSON.parse(item) as Read['item'];
  const body = new TextEncoder().encode(rest.join('\n'));
  expect(new TextDecoder().decode(body.slice(parsed.length))).toBe('\n');
  return {
    head: JSON.parse(head) as Read['head'],
    item: parsed,
    event: JSON.parse(new TextDecoder().decode(body.slice(0, parsed.length))) as Read['event'],
  };
}
const build = (over: Partial<CrashReport> = {}) =>
  buildCrashEnvelope(report(over), ERROR_CATALOGUE);

/** An error whose stack is `lines` under its own message, as V8 writes it. */
function failed(error: Error, lines: readonly string[], shown = error.message): Error {
  error.stack = `Error${shown === '' ? '' : `: ${shown}`}\n${lines.map((l) => `    at ${l}`).join('\n')}`;
  return error;
}
const errorEvent = (error: unknown, root = ROOT) =>
  read(build({ fact: { kind: 'error', error, root } })).event.exception.values[0];

describe('crash envelope', () => {
  it('L29 AC 16: has the version, the system, the code and the frames of Koda, and nothing else', () => {
    const error = failed(new KodaError('db.corrupt', { detail: 'page 4 of notes' }), [
      `Store.read (file://${HERE}/core-entry.js:10:4)`,
      `async Promise.all (index 0)`,
      `get (${ROOT}/node_modules/better-sqlite3/lib/database.js:9:2)`,
      `new Runner (${ROOT}/node_modules/.pnpm/x@1/node_modules/@scope/pkg/dist/i.mjs:9:2)`,
      `${HERE}/chunks/chunk-A1.js:300:12`,
      'process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
      'Hook.run (/home/ana/secret-project/hook.js:1:1)',
      'eval (eval at run (/home/ana/x.js:1:1), <anonymous>:1:1)',
    ]);
    const { head, item, event } = read(build({ fact: { kind: 'error', error, root: ROOT } }));
    expect([head, item.type]).toEqual([{ event_id: event['event_id'] }, 'event']);
    expect(event).toEqual({
      event_id: eventId('01K7W0M8Q0ABCDEFGHJKMNPQRS'),
      timestamp: 1_760_000_000.123,
      platform: 'node',
      level: 'fatal',
      release: 'koda@1.4.0-beta.2',
      environment: 'beta-signed',
      user: null,
      contexts: {
        os: { name: 'Linux', version: '6' },
        device: { arch: 'x64' },
        runtime: { name: 'node', version: '24.11.1' },
        koda: { process: 'core', uptime: '10-60m', electron: '45.7.0' },
      },
      tags: {
        contractVersion: '0.12.0',
        schemaVersion: '20260101000000_core_kernel',
        safeMode: 'false',
        process: 'core',
      },
      exception: {
        values: [
          {
            type: 'KodaError',
            value: 'db.corrupt',
            mechanism: { type: 'koda', handled: false },
            stacktrace: {
              frames: [
                {
                  function: 'process.processTicksAndRejections',
                  module: 'node:internal/process/task_queues',
                  in_app: false,
                },
                {
                  function: '<anonymous>',
                  filename: 'out/main/chunks/chunk-A1.js',
                  in_app: true,
                  lineno: 300,
                  colno: 12,
                },
                { function: 'new Runner', module: '@scope/pkg', in_app: false },
                { function: 'get', module: 'better-sqlite3', in_app: false },
                {
                  function: 'Store.read',
                  filename: 'out/main/core-entry.js',
                  in_app: true,
                  lineno: 10,
                  colno: 4,
                },
              ],
            },
          },
        ],
      },
    });
  });

  it('L29 §5.9.2: a real error of this process keeps its own frames and loses its message', () => {
    const path = new URL('../../..', import.meta.url).href;
    const thrown = (() => {
      try {
        return new KodaError('db.corrupt', { detail: 'canary\n    at canary (/x.js:1:1)' });
      } catch {
        return undefined;
      }
    })();
    const { type, value, stacktrace } = errorEvent(thrown, path);
    expect([type, value]).toEqual(['KodaError', 'db.corrupt']);
    expect(stacktrace?.frames.at(-1)).toMatchObject({
      filename: 'src/contracts/security/crash-envelope.test.ts',
      in_app: true,
    });
    expect(JSON.stringify(stacktrace)).not.toContain('canary');
  });

  it('L29 §5.9.2: reads the folder of Windows, a folder with a space and an address of a file', () => {
    const of = (root: string, place: string) =>
      errorEvent(failed(new Error('x'), [`run (${place}:1:2)`]), root).stacktrace?.frames[0];
    const own = { function: 'run', filename: 'out/main/a.js', in_app: true, lineno: 1, colno: 2 };
    const windows = 'C:\\Users\\Ana B\\Koda\\app.asar';
    expect(of(windows, `${windows}\\out\\main\\a.js`)).toEqual(own);
    expect(of(windows, 'file:///C:/Users/Ana%20B/Koda/app.asar/out/main/a.js')).toEqual(own);
    expect(of('/Users/Ana B/app.asar', 'file:///Users/Ana%20B/app.asar/out/main/a.js')).toEqual(
      own,
    );
    expect(of('/app', 'file:///app/%E0%A4%A/a.js')).toBeUndefined();
    expect(of('/app', '/application/a.js')).toBeUndefined();
    expect(of('/app', '/app/../home/ana/a.js')).toBeUndefined();
    expect(of('', '/home/ana/a.js')).toBeUndefined();
  });

  it('L29 §5.9.2: a stack that does not start with its message has no frames', () => {
    const lines = [`run (${HERE}/a.js:1:2)`];
    expect(errorEvent(failed(new Error('new'), lines, 'an older text')).stacktrace).toBeUndefined();
    expect(errorEvent(failed(new Error(''), lines)).stacktrace?.frames).toHaveLength(1);
    expect(errorEvent(failed(new Error('later'), lines, '')).stacktrace?.frames).toHaveLength(1);
    expect(errorEvent('only text')).toEqual({
      ...{ type: 'Error', mechanism: { type: 'koda', handled: false } },
    });
    const trap = new Error('x');
    Object.defineProperty(trap, 'stack', {
      get() {
        throw new Error('canary');
      },
    });
    expect(errorEvent(trap)).toMatchObject({ type: 'Error' });
  });

  it('L01 AC 29: a native crash is modules and offsets, and what is not of the app or system is other', () => {
    const at = (path: string, offset = 4_096): NativeFrame => ({ path, offset });
    const native = (program: string, frames: NativeFrame[]) =>
      read(build({ fact: { kind: 'native', code: 11, program, frames } })).event;
    const { platform, exception } = native('/home/ana/apps/Koda Ana/koda', [
      at('/home/ana/apps/Koda Ana/koda', 0xabc),
      at('/usr/lib/x86_64-linux-gnu/libc.so.6'),
      at('/home/ana/apps/Koda Ana/resources/app.asar.unpacked/x/better_sqlite3.node'),
      at('/home/ana/apps/Koda Ana/diary.so'),
      at('/home/ana/apps/Koda Ana/resources/app.asar.unpacked/../../../diary.so'),
      at('linux-vdso.so.1', -1),
    ]);
    expect(platform).toBe('native');
    expect(exception.values[0]).toEqual({
      type: 'native_0xb',
      mechanism: { type: 'koda', handled: false },
      stacktrace: {
        frames: [
          { function: 'linux-vdso.so.1+unknown', module: 'linux-vdso.so.1', in_app: false },
          { function: 'other+0x1000', module: 'other', in_app: false },
          { function: 'other+0x1000', module: 'other', in_app: false },
          { function: 'better_sqlite3.node+0x1000', module: 'better_sqlite3.node', in_app: false },
          { function: 'libc.so.6+0x1000', module: 'libc.so.6', in_app: false },
          { function: 'koda+0xabc', module: 'koda', in_app: true },
        ],
      },
    });
    const names = (program: string, path: string) =>
      native(program, [at(path)]).exception.values[0].stacktrace?.frames[0]?.['module'];
    const mac =
      '/Users/ana/Apps/Koda.app/Contents/Frameworks/Koda Helper.app/Contents/MacOS/Koda Helper';
    const frameworks = '/Users/ana/Apps/Koda.app/Contents/Frameworks';
    expect(names(mac, `${frameworks}/Electron Framework.framework/Electron Framework`)).toBe(
      'Electron Framework',
    );
    expect(names(mac, '/Users/ana/Apps/Ana.app/Contents/MacOS/Ana')).toBe('other');
    const windows = 'C:\\Users\\ana\\AppData\\Local\\Programs\\Koda\\Koda.exe';
    expect(names(windows, 'C:\\Windows\\System32\\ntdll.dll')).toBe('ntdll.dll');
    expect(names(windows, 'C:\\Users\\ana\\hook.dll')).toBe('other');
    expect(names('koda', '/home/ana/hook.so')).toBe('other');
  });

  it.each([
    ['darwin', '24.6.0', 'macOS', '15'],
    ['darwin', '25.1.0', 'macOS', '26'],
    ['win32', '10.0.26100', 'Windows', '11'],
    ['win32', '10.0.19045', 'Windows', '10'],
    ['linux', '5.15.167.4-ana-WSL2', 'Linux', '5'],
    ['ana', '1', 'unknown', 'unknown'],
  ])('L29 §5.9.2: %s %s is %s %s', (platform, release, name, version) => {
    const { event } = read(build({ system: { ...report().system, platform, release } }));
    expect(event['contexts']).toMatchObject({ os: { name, version } });
  });

  it('L29 §5.9.2: the time a process ran is one of seven words', () => {
    const uptime = (uptimeMs: number | null) =>
      (read(build({ uptimeMs })).event['contexts'] as { koda: { uptime: string } }).koda.uptime;
    expect([0, 59_999, 60_000, 3_599_999, 28_799_999, 86_399_999, 86_400_000].map(uptime)).toEqual([
      '<1m',
      '<1m',
      '1-10m',
      '10-60m',
      '1-8h',
      '8-24h',
      '>24h',
    ]);
    expect([null, -1, Number.NaN].map(uptime)).toEqual(['unknown', 'unknown', 'unknown']);
  });
});

/** A small generator, so that a failure can be made again. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

describe('crash envelope, property', () => {
  const CANARY = 'KODA-CANARY';
  /** What a person wrote, in the shapes that could pass for a part of a report. */
  const shapes = [
    CANARY,
    `${CANARY}\n    at ${CANARY} (${HERE}/${CANARY}.js:1:1)`,
    `x\n    at run (${HERE}/a.js:1:1)\n    at ${CANARY} (${HERE}/${CANARY}/b.js:1:1)`,
    `1.0.0-${CANARY}`,
    `${CANARY}@example.com`,
    `/home/${CANARY}/work`,
    `C:\\Users\\${CANARY}\\work`,
    `"}\n{"type":"attachment","length":11}\n${CANARY}`,
    `TypeError: ${CANARY}`,
  ];

  it('L29 AC 16: no text of a person gets into it, wherever it stands', () => {
    for (let seed = 1; seed <= 2_000; seed += 1) {
      const next = numbers(seed);
      const some = () => shapes[next(shapes.length)] ?? CANARY;
      const maybe = <T>(value: T): T | string => (next(3) === 0 ? some() : value);
      const error = new Error(some());
      // V8 writes a frame on one line, and the names inside of the app are words of its source.
      const place = () => some().replaceAll('\n', ' ');
      const lines = Array.from({ length: next(6) }, () =>
        next(2) ? `${place()} (${place()}:1:1)` : `run (${next(2) ? HERE : place()}/a.js:1:1)`,
      );
      failed(error, lines, next(4) === 0 ? `older ${some()}` : error.message);
      if (next(3) === 0) error.name = some();
      Object.assign(error, { code: some(), path: some(), cause: some(), detail: some() });
      const fact: CrashReport['fact'] =
        next(3) === 0
          ? {
              kind: 'native',
              code: next(1_000_000),
              program: next(2) ? '/opt/Koda/koda' : `/home/${CANARY}/koda`,
              frames: Array.from({ length: next(5) }, () => ({
                path: next(2) ? some() : `/home/${CANARY}/${CANARY}.so`,
                offset: next(1_000_000),
              })),
            }
          : { kind: 'error', error: next(5) ? error : some(), root: ROOT };
      const envelope = build({
        process: maybe('core') as CrashReport['process'],
        build: {
          version: maybe('1.0.0'),
          channel: maybe('stable'),
          track: maybe('signed'),
          contractVersion: maybe('0.12.0'),
          schemaVersion: maybe('20260101000000_core_kernel'),
        },
        system: {
          platform: maybe('linux'),
          release: maybe('6.8.0'),
          arch: maybe('x64'),
          node: maybe('24.1.0'),
          electron: maybe('45.0.0'),
        },
        fact,
      });
      expect(envelope.includes(CANARY), `seed ${seed}: ${envelope}`).toBe(false);
      expect(envelope.split('\n')).toHaveLength(4);
      // eslint-disable-next-line no-control-regex -- the length in the head counts bytes
      expect(/^[\x00-\x7f]*$/.test(envelope)).toBe(true);
      const { event } = read(envelope);
      expect(Object.keys(event)).toEqual([
        ...['event_id', 'timestamp', 'platform', 'level', 'release', 'environment'],
        ...['user', 'contexts', 'tags', 'exception'],
      ]);
    }
  });

  it('L29 §5.9.2: the longest stack stays far below the size of an example', () => {
    const lines = Array.from(
      { length: 500 },
      () => `${'a'.repeat(100)} (${HERE}/${'b'.repeat(150)}.js:1:1)`,
    );
    expect(
      build({ fact: { kind: 'error', error: failed(new Error('x'), lines), root: ROOT } }).length,
    ).toBeLessThan(65_536);
    expect(CRASH_PROCESSES).toContain('unknown');
  });
});

describe('crash address', () => {
  it.each([
    ['https://abc123@sentry.example.com/42', 'https://sentry.example.com/api/42/envelope/'],
    [
      'https://abc@host.example:8443/tools/glitch/7/',
      'https://host.example:8443/tools/glitch/api/7/envelope/',
    ],
    ['http://abc@127.0.0.1:9000/1', 'http://127.0.0.1:9000/api/1/envelope/'],
  ])('L29 §5.9.2: %s goes to %s', (dsn, url) => {
    expect(parseDsn(dsn)).toMatchObject({ url, host: new URL(url).host });
  });

  it.each([
    '',
    'http://abc@example.com/1',
    'http://abc@127.0.0.1.example.com/1',
    'ftp://abc@example.com/1',
    'https://example.com/1',
    'https://abc@example.com/',
    'https://abc@example.com/project',
    'https://a%20b@example.com/1',
    'https://abc@example.com/a%20b/1',
  ])('L29 §5.9.2: %s is no address', (dsn) => {
    expect(parseDsn(dsn)).toBeUndefined();
  });
});

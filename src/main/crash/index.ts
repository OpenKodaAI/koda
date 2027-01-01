import { basename, join } from 'node:path';
import type { BridgeResult } from '@koda/contracts/host-bridge';
import { ERROR_CATALOGUE } from '@koda/contracts/errors';
import { buildCrashEnvelope, parseDsn } from '@koda/contracts/security/crash-envelope';
import type { MainClock } from '../crash-history';
import { deleteOldDumps, listDumps, type Dump } from './dumps';
import { newId, readPlain } from './files';
import { MINIDUMP_MAX_BYTES, parseMinidump } from './minidump';
import { createOutbox } from './outbox';
import { createSender, type Post, type Sender } from './sender';
import { createStateFile, freshState, type CrashRun, type CrashState } from './state';

export interface CrashDeps {
  clock: MainClock;
  /** `userData/crash`. */
  dir: string;
  /** `userData/Crashpad`. */
  crashpad: string;
  run: Omit<CrashRun, 'at' | 'cores'>;
  system: { platform: string; release: string; arch: string };
  /** `crashDefaultDsn` of the build. */
  defaultDsn: string | undefined;
  post: Post;
  log: (message: string) => void;
}

export interface CrashSetting {
  enabled: boolean;
  /** `''`: the address of the build. */
  endpoint: string;
}

/**
 * The crash reports in main (L29 §5.9): old dumps go, and only while the person lets reports go, a
 * new dump becomes an envelope and the envelopes leave. Main knows nothing of the setting until the
 * Core tells it, and does nothing until then.
 */
export function createCrashReports(deps: CrashDeps) {
  const { clock, log } = deps;
  const outbox = createOutbox(join(deps.dir, 'outbox'));
  const file = createStateFile(join(deps.dir, 'state.json'));
  const cores: CrashRun['cores'] = [];
  const startedAt = clock.now();

  let wanted: CrashSetting | undefined;
  let state: CrashState | undefined;
  let sender: Sender | undefined;
  /** One change at a time. */
  let work: Promise<void> = Promise.resolve();
  let writing: Promise<void> = Promise.resolve();

  const save = (): Promise<void> => {
    writing = writing.then(async () => {
      if (state) await file.save(state);
    });
    const done = writing;
    writing = writing.catch(() => undefined);
    return done;
  };

  async function report({ file: dump, at }: Dump, now: CrashState, on: () => boolean) {
    const bytes = await readPlain(dump, MINIDUMP_MAX_BYTES);
    const facts = bytes && parseMinidump(bytes);
    // Another version may have run then, so the facts of its own run go with it.
    const run = now.runs.findLast((one) => one.at <= at) ?? now.runs[0];
    if (!facts || !run) return log('a crash dump was not readable');
    const core = run.cores.find(({ pid }) => pid === facts.pid);
    const id = newId(facts.at);
    const envelope = buildCrashEnvelope(
      {
        ...{ id, at: facts.at, uptimeMs: facts.uptimeMs, safeMode: core?.safeMode ?? false },
        process: core ? 'core' : facts.process,
        build: run,
        system: { ...deps.system, node: run.node, electron: run.electron },
        fact: { kind: 'native', ...facts },
      },
      ERROR_CATALOGUE,
    );
    if (on()) await outbox.add(id, envelope, clock.now());
  }

  /** The dumps since the person said yes that nobody read. */
  async function collect(now: CrashState, on: () => boolean): Promise<void> {
    for (const dump of await listDumps(deps.crashpad)) {
      const name = basename(dump.file);
      if (!on()) return;
      if (dump.at < now.since || now.seen.includes(name)) continue;
      // Noted first: a dump that ends main would end it at each start.
      now.seen.push(name);
      await save();
      await report(dump, now, on).catch(() => log('a crash report was not written'));
    }
  }

  async function turnOff(): Promise<void> {
    state = undefined;
    await writing;
    await Promise.all([outbox.clear(), file.remove()]);
  }

  async function turnOn(endpoint: string, on: () => boolean): Promise<void> {
    const first = state === undefined;
    if (!state) {
      state = (await file.load()) ?? freshState(clock.now());
      state.runs = [...state.runs, { ...deps.run, at: startedAt, cores }].slice(-10);
      await save();
    }
    const now = state;
    if (first) await collect(now, on);
    const target = parseDsn(endpoint === '' ? (deps.defaultDsn ?? '') : endpoint);
    if (!on() || !target) return;
    const client = `koda/${deps.run.version}`;
    sender = createSender({ clock, outbox, post: deps.post, client, state: now, save }, target);
  }

  return {
    /** The setting, on each start of the Core and on each change. */
    configure(setting: CrashSetting): Promise<void> {
      if (wanted?.enabled === setting.enabled && wanted.endpoint === setting.endpoint) return work;
      wanted = setting;
      // Now, and not when it is its turn: a send on its way ends here.
      const old = sender;
      sender = undefined;
      const ended = old?.stop();
      work = work
        .then(async () => {
          await ended;
          const on = () => wanted === setting;
          // An "off" is always done, also when an "on" has followed it.
          if (!setting.enabled) await turnOff();
          else if (on()) await turnOn(setting.endpoint, on);
        })
        .catch(() => log('crash reports: the folder is not usable'));
      return work;
    },

    /** A Core has started. A dump tells the number of its process only. */
    coreStarted(core: CrashRun['cores'][number]): void {
      cores.push(core);
      if (cores.length > 50) cores.shift();
      if (state) void save().catch(() => undefined);
    },

    deleteOldDumps: () => deleteOldDumps(deps.crashpad, clock.now()),

    async status(): Promise<BridgeResult<'crash.uploadStatus'>> {
      const queued = (await outbox.list(clock.now())).length;
      if (!state) return { queued };
      const { lastSentAt, lastError } = state;
      return {
        queued,
        ...(lastSentAt === undefined ? {} : { lastSentAt: new Date(lastSentAt).toISOString() }),
        ...(lastError ? { lastError } : {}),
      };
    },

    async stop(): Promise<void> {
      wanted = undefined;
      await sender?.stop();
      await work;
      await writing;
    },
  };
}
export type CrashReports = ReturnType<typeof createCrashReports>;

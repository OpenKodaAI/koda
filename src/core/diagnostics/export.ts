import { createReadStream, createWriteStream, existsSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import type { BridgeParams, BridgeResult } from '@koda/contracts/host-bridge';
import type { KodaInputs } from '@koda/contracts/rpc';
import {
  asKodaError,
  KodaError,
  toIso,
  type Clock,
  type IdGenerator,
  type Logger,
} from '../kernel';
import { cleanJson, cleanLine } from './clean';
import { homeMask } from './mask';
import type { PerfMonitor } from './ports';

const DAY_MS = 86_400_000;
const LOG_DAYS = 3;
const DUMP_DAYS = 7;
/** The contract tells no more names, and Crashpad keeps fewer. */
const DUMPS_MAX = 900;
const DUMP_FOLDERS = ['new', 'pending', 'completed', 'reports'];

/** An entry of the zip, as storage's writer takes it. */
export interface ZipPart {
  name: string;
  file?: string;
  bytes?: Uint8Array;
}

export interface ExportDeps {
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  monitor: Pick<PerfMonitor, 'samples' | 'slow' | 'marks'>;
  /** `app.about`. */
  about(): Promise<unknown>;
  /** The redactor of L03 §5.6 with the secrets of now: one that was saved after a line was written. */
  redact(text: string): string;
  /** The home folder in each form that the system gives. */
  homes(): readonly string[];
  dirs: { data: string; logs: string; tmp: string; dumps: string };
  bridge: {
    call<M extends 'os.pickFolder' | 'os.confirm'>(
      method: M,
      params: BridgeParams<M>,
    ): Promise<BridgeResult<M>>;
  };
  redeem(token: string, clientId: string): { path: string; kind: 'file' | 'directory' };
  writeZip(dest: string, entries: Iterable<ZipPart>): Promise<unknown>;
}

export interface ExportInput {
  destination: KodaInputs['app']['exportDiagnostics']['destination'];
  includeCrashDumps: boolean;
}

/** A log file with each line cleaned, in a file of its own: a day of logs can be large. */
async function cleaned(from: string, to: string, clean: (line: string) => string): Promise<void> {
  async function* lines() {
    for await (const line of createInterface({
      input: createReadStream(from),
      crlfDelay: Infinity,
    }))
      yield `${clean(line)}\n`;
  }
  // One pipeline: an error of the file while nobody waits for it would end the Core (R5724).
  await pipeline(lines, createWriteStream(to, { flags: 'wx', mode: 0o600 }));
}

async function dumpsOf(folder: string, since: number): Promise<ZipPart[]> {
  const parts: ZipPart[] = [];
  for (const step of DUMP_FOLDERS) {
    const dir = join(folder, step);
    for (const name of await readdir(dir).catch(() => [])) {
      const file = join(dir, name);
      const info = await lstat(file).catch(() => undefined);
      if (!info?.isFile() || !name.endsWith('.dmp') || info.mtimeMs < since) continue;
      parts.push({ name: `crash-dumps/${name}`, file });
    }
  }
  return parts.slice(0, DUMPS_MAX);
}

/** `app.exportDiagnostics` (L29 §5.9.1). It asks nobody outside of this computer for anything. */
export function createDiagnosticsExport(deps: ExportDeps) {
  const { clock, dirs } = deps;

  async function folderOf({ destination }: ExportInput, clientId: string): Promise<string> {
    if (typeof destination === 'string') {
      const grant = deps.redeem(destination, clientId);
      if (grant.kind !== 'directory') throw new KodaError('path.grant_invalid');
      return grant.path;
    }
    const { path } = await deps.bridge.call('os.pickFolder', {
      titleKey: 'privacy.export_folder_title',
    });
    if (path === null) throw new KodaError('rpc.cancelled');
    return path;
  }

  /** Not into Koda's own folder: "Delete all data" would take it, and the next export would grow. */
  async function checkFolder(folder: string): Promise<void> {
    const failed = (reason: string) => new KodaError('app.export_failed', { detail: reason });
    const info = await stat(folder).catch(() => undefined);
    if (!info?.isDirectory()) throw failed('no folder');
    const [real, data] = [realpathSync.native(folder), realpathSync.native(dirs.data)];
    if (real === data || real.startsWith(data + sep)) throw failed('data folder');
  }

  async function partsOf(input: ExportInput, work: string): Promise<ZipPart[]> {
    const masked = homeMask(deps.homes());
    const clean = (text: string) => masked(deps.redact(text));
    const json = (name: string, value: unknown): ZipPart => ({
      name,
      bytes: Buffer.from(`${cleanJson(value, clean, 2)}\n`),
    });
    const { monitor } = deps;
    const now = clock.now();
    const parts = [
      json('about.json', await deps.about()),
      json('perf.json', {
        slow: monitor.slow(),
        marks: monitor.marks(),
        samples: monitor.samples(),
      }),
    ];
    for (let ago = LOG_DAYS - 1; ago >= 0; ago -= 1) {
      const name = `core-${toIso(now - ago * DAY_MS).slice(0, 10)}.jsonl`;
      const from = join(dirs.logs, name);
      if (!(await lstat(from).catch(() => undefined))?.isFile()) continue;
      await cleaned(from, join(work, name), (line) => cleanLine(line, clean));
      parts.push({ name: `logs/${name}`, file: join(work, name) });
    }
    if (input.includeCrashDumps)
      parts.push(...(await dumpsOf(dirs.dumps, now - DUMP_DAYS * DAY_MS)));
    return parts;
  }

  return async function exportDiagnostics(input: ExportInput, clientId: string) {
    const folder = await folderOf(input, clientId);
    await checkFolder(folder);
    if (input.includeCrashDumps) {
      const { confirmed } = await deps.bridge.call('os.confirm', {
        titleKey: 'privacy.export_dumps_title',
        detailKey: 'privacy.export_dumps_risk',
      });
      if (!confirmed) throw new KodaError('rpc.cancelled', { detail: 'crash dumps' });
    }
    const id = deps.ids.ulid();
    const work = join(dirs.tmp, `diagnostics-${id}`);
    const part = join(folder, `.koda-diagnostics-${id}.part`);
    const stamp = toIso(clock.now()).slice(0, 19).replaceAll(/[-:]/g, '');
    try {
      await mkdir(work, { recursive: true, mode: 0o700 });
      const parts = await partsOf(input, work);
      await deps.writeZip(part, parts);
      let path = join(folder, `koda-diagnostics-${stamp}.zip`);
      if (existsSync(path)) path = join(folder, `koda-diagnostics-${stamp}-${id}.zip`);
      await rename(part, path);
      return { path, files: parts.map(({ name }) => name) };
    } catch (error) {
      // The reason can name a folder of the person. The log gets the code of the system.
      deps.logger.warn('diagnostics.export_failed', { code: codeOf(error) });
      throw new KodaError('app.export_failed', { detail: codeOf(error) });
    } finally {
      await rm(part, { force: true }).catch(() => undefined);
      await rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

/** `ENOSPC`, or the code of an error of Koda. */
function codeOf(error: unknown): string {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : asKodaError(error).code;
}

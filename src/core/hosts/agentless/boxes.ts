import { posix } from 'node:path';
import type { Duplex } from 'node:stream';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { InstallHost } from '../install';
import type { HostBoxes, HostCommand, HostFiles, HostLink } from '../ports';
import { toLocalPort } from '../ssh';
import { boxes, doorFits, launchBoxed } from './launch';
import { leadsOf } from './leads-script';
import { DOOR_NAME, DOOR_PORT } from './linux-script';
import { boxOf, doorOf } from './names';
import { changedFiles, noteLaunch } from './note-script';

/** What goes around the commands of agents on a host without a Core of its own (L24b §5.7). */

export interface BoxDeps {
  link: Pick<HostLink, 'listen'>;
  files: Pick<HostFiles, 'mkdir' | 'remove' | 'lstat' | 'touch'>;
  script: InstallHost['script'];
  newMark(): string;
  os: string;
  /** The folder of the running commands, as its full path. */
  run: string;
  /** The program that leads from inside the sandbox to a socket. Undefined where it cannot run. */
  bridge(): Promise<string | undefined>;
}

/** What one answer about changed files may hold. A command that changes more is not followed. */
const CHANGED_BYTES = 8 * 1024 * 1024;
const CHANGED_MS = 120_000;
const LEADS_MS = 30_000;
const LEADS_BYTES = 1024 * 1024;
const NEVER = new AbortController().signal;
/** No name on a host is longer, and a line of a name begins with its digest. */
const FileSchema = z.object({
  path: z.string().max(65_536).refine(posix.isAbsolute),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** One line of `sha256sum`. It writes a line break in a name as two signs, and says so. */
function fileOf(line: string) {
  const [, odd, sha256, name = ''] = /^(\\?)([0-9a-f]{64}) [ *](.*)$/s.exec(line) ?? [];
  const path = odd
    ? name.replace(/\\(.)/g, (_, sign) => (sign === 'n' ? '\n' : String(sign)))
    : name;
  const file = FileSchema.safeParse({ path, sha256 });
  return file.success ? file.data : undefined;
}

export function createHostBoxes(deps: BoxDeps): HostBoxes {
  const { link, files, run } = deps;
  const unavailable = () =>
    new KodaError('guardrail.denied', { params: { reason: 'sandbox_unavailable' } });
  const there = async (path: string) => (await files.lstat(path)) !== null;

  /** What leads from inside the sandbox to a door that is open. */
  async function through(id: string, port: number) {
    if (deps.os === 'darwin') return { port };
    const bridge = await deps.bridge();
    const door = doorOf(run, id);
    if (bridge === undefined || !doorFits(door)) throw unavailable();
    return { bridge, door };
  }
  async function lead(from: Parameters<HostLink['listen']>[0], port: number) {
    const open = new Set<Duplex>();
    const door = await link.listen(from, (stream) => {
      open.add(stream);
      stream.once('close', () => open.delete(stream));
      toLocalPort(port, stream);
    });
    return {
      at: door.port ?? DOOR_PORT,
      async close() {
        for (const stream of open) stream.destroy();
        await door.close();
      },
    };
  }

  return {
    noted: (id, command, { roots, quiet = [] }): HostCommand => ({
      ...command,
      argv: noteLaunch(boxOf(run, id), command.argv, { roots, quiet }),
    }),
    async confined(id, command, { fence, way, quiet = [], terminal = false }) {
      const { os } = deps;
      if (!boxes(os)) throw unavailable();
      const argv = launchBoxed({
        ...{ os, argv: command.argv, cwd: command.cwd, box: boxOf(run, id) },
        ...{ fence, quiet, terminal },
        way: typeof way === 'object' ? await through(id, way.door) : way,
      });
      return { ...command, argv };
    },
    relay: async () =>
      // A Mac lets a command reach one port of the host, so it needs no program of its own there.
      deps.os === 'darwin' ||
      (deps.os === 'linux' &&
        doorFits(doorOf(run, 'x'.repeat(10))) &&
        (await deps.bridge()) !== undefined),
    async door(id, port, again = 0) {
      if (deps.os === 'darwin') return lead({ port: again }, port);
      const folder = doorOf(run, id);
      if (!(await there(folder))) await files.mkdir(folder, 0o700);
      const socketPath = posix.join(folder, DOOR_NAME);
      // What an earlier connection left. The server takes no name that is in use.
      if (await there(socketPath)) await files.remove(socketPath);
      return lead({ socketPath }, port);
    },
    async said(id) {
      const box = boxOf(run, id);
      const [refused, failed, blocked] = await Promise.all(
        ['refused', 'failed', 'net'].map((name) => there(`${box}/${name}`)),
      );
      return { refused: !!refused, failed: !!failed, blocked: !!blocked };
    },
    async leads(paths) {
      const mark = deps.newMark();
      const { stdout } = await deps.script(leadsOf(run, paths, mark), {
        ...{ timeoutMs: LEADS_MS, maxBytes: LEADS_BYTES, signal: NEVER },
      });
      const lines = stdout.split('\n');
      if (!lines.includes(`${mark} done`))
        throw new KodaError('guardrail.scope_race', { detail: 'where a denied path leads' });
      const places = paths.map((): string[] => []);
      for (const line of lines) {
        if (!line.startsWith(`${mark} led `)) continue;
        const [, no = '', path = ''] = /^(\d+) (\/.*)$/.exec(line.slice(mark.length + 5)) ?? [];
        places[Number(no)]?.push(path);
      }
      return places;
    },
    async changed(id, signal = NEVER) {
      const box = boxOf(run, id);
      const race = (detail: string) => new KodaError('guardrail.scope_race', { detail });
      // Some file systems count whole seconds, so what changed in the second before counts too.
      const noted = await files.lstat(`${box}/was`);
      if (!noted) throw race('no note of the folders');
      await files.touch(`${box}/was`, Math.floor(noted.mtimeMs / 1_000) - 1);
      const mark = deps.newMark();
      const { stdout, stderr } = await deps.script(changedFiles(box, mark), {
        timeoutMs: CHANGED_MS,
        maxBytes: CHANGED_BYTES,
        signal,
      });
      if (!stdout.endsWith(`\n${mark} done\n`) && stdout !== `${mark} done\n`)
        throw race(/ fail (\w+)/.exec(stderr)?.[1] ?? 'the changed files');
      const found = stdout.split('\n').flatMap((line) => fileOf(line) ?? []);
      return [...new Map(found.map((file) => [file.path, file])).values()];
    },
  };
}

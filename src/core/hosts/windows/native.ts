import { win32 } from 'node:path';
import * as z from 'zod';
import { KodaError, type Clock } from '../../kernel';
import type { HostFiles, HostLink, HostNative } from '../ports';
import { WINDOWS_COMMAND } from '../script';
import { askOnce, eachLine, failureOf, jsonOf, type AskFiles } from './ask';
import { read } from './files';
import type { Tier } from './launch';
import { isWindowsPath, placeOf } from './places';

/** Copies, moves, links, changes and ports of a Windows host (L24b §5.30). */

const PORTS_MS = 30_000;
const PortsSchema = z.object({
  sockets: z.array(
    z.object({
      address: z.string().max(64),
      port: z.int().min(0).max(65_535),
      pid: z.int().min(0),
    }),
  ),
  parents: z.array(z.tuple([z.int().min(0), z.int().min(0), z.string().max(1_024)])),
});
const NoteSchema = z.object({
  ready: z.literal(true).optional(),
  lost: z.literal(true).optional(),
  gone: z.literal(true).optional(),
  changes: z.array(z.tuple([z.string(), z.string().max(32_768)])).default([]),
});

export function createWindowsNative(deps: {
  link: Pick<HostLink, 'exec'>;
  clock: Clock;
  tier(): Promise<Tier>;
  files: Pick<HostFiles, 'stat'>;
  /** A channel of its own: a large folder may take minutes, and the other questions go on. */
  ask: AskFiles;
}): Omit<HostNative, 'find' | 'folder' | 'erase' | 'sweep' | 'servers'> {
  const { link, clock, tier, files, ask } = deps;
  const two = async (op: 'copy' | 'move', from: string, to: string) => {
    await ask({ op, from: placeOf(from), to: placeOf(to) });
  };
  return {
    copy: (from, to) => two('copy', from, to),
    move: (from, to) => two('move', from, to),
    async link(target, path) {
      const place = placeOf(path);
      const leads = placeOf(
        isWindowsPath(target) ? target : win32.join(win32.dirname(place), target),
      );
      const dir = (await files.stat(leads))?.kind === 'dir';
      await ask({ op: 'symlink', path: place, target: target.replaceAll('/', '\\'), dir });
    },
    async watch(path, { everyMs, signal }, onChange) {
      const start = (await tier()).start(['watch']);
      const channel = await link.exec(WINDOWS_COMMAND, { class: 'long', signal });
      channel.stdin.on('error', () => undefined);
      channel.stderr.resume();
      const stop = () => channel.close();
      signal.addEventListener('abort', stop, { once: true });
      let refused: unknown;
      let gone = false;
      try {
        eachLine(channel.stdout, (line) => {
          const answer = jsonOf(line);
          refused ??= failureOf(answer);
          const note = NoteSchema.safeParse(answer);
          if (signal.aborted || !note.success) return;
          // What happened before the first line is not told.
          if (note.data.ready || note.data.lost) onChange('change', null);
          gone ||= note.data.gone ?? false;
          for (const [kind, name] of note.data.changes)
            onChange(kind === 'change' ? 'change' : 'rename', name.replaceAll('\\', '/'));
          if (gone) stop();
        });
        channel.stdin.write(start + JSON.stringify({ roots: [placeOf(path)], everyMs }) + '\n');
        await channel.exited;
        if (refused !== undefined) throw refused;
        if (!gone && !signal.aborted) throw new KodaError('host.unreachable', { detail: 'watch' });
      } finally {
        signal.removeEventListener('abort', stop);
        channel.close();
      }
    },
    async listeners() {
      const use = { class: 'short', timeoutMs: PORTS_MS } as const;
      const answer = await askOnce(link, clock, await tier(), ['ports'], {}, use);
      const { sockets, parents } = read(PortsSchema, answer);
      return {
        sockets,
        processes: parents.map(([pid, parent, name]) => ({ pid, parent, name })),
      };
    },
  };
}

import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import type { ListeningSocket, OwnedListener } from '../ports';

/**
 * `listListeningPorts` on Linux (L08 §5.7; U's `web-fetch` loopback exception): TCP sockets in
 * `LISTEN` from `/proc/net/tcp{,6}`, matched to the given processes and their descendants through
 * `/proc/<pid>/fd` socket inodes. Other platforms report the capability as absent (the loopback
 * exception then never applies, which fails closed).
 */

const LISTEN = '0A';

export interface Listener {
  inode: string;
  port: number;
  address: string;
}

function hexAddress(hex: string): string {
  if (hex.length === 8) {
    const bytes = hex.match(/../g) ?? [];
    return bytes
      .reverse()
      .map((b) => Number.parseInt(b, 16))
      .join('.');
  }
  const words = (hex.match(/.{8}/g) ?? []).map((w) => (w.match(/../g) ?? []).reverse().join(''));
  const groups = words.join('').match(/.{4}/g) ?? [];
  return groups.map((g) => g.replace(/^0+(?=.)/, '').toLowerCase()).join(':');
}

export function parseProcNet(text: string): Listener[] {
  const out: Listener[] = [];
  for (const line of text.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 10 || cols[3] !== LISTEN) continue;
    const [addr, port] = (cols[1] ?? '').split(':');
    if (!addr || !port) continue;
    out.push({ inode: cols[9] ?? '', port: Number.parseInt(port, 16), address: hexAddress(addr) });
  }
  return out;
}

async function listeners(procRoot: string): Promise<Map<string, Listener>> {
  const map = new Map<string, Listener>();
  for (const file of ['tcp', 'tcp6']) {
    const text = await fsp.readFile(join(procRoot, 'net', file), 'utf8').catch(() => '');
    for (const l of parseProcNet(text)) map.set(l.inode, l);
  }
  return map;
}

/** `pids` and every process whose parent chain reaches one of them. */
async function withDescendants(procRoot: string, pids: readonly number[]): Promise<Set<number>> {
  const parent = new Map<number, number>();
  for (const name of await fsp.readdir(procRoot).catch(() => [] as string[])) {
    if (!/^\d+$/.test(name)) continue;
    const stat = await fsp.readFile(join(procRoot, name, 'stat'), 'utf8').catch(() => null);
    const after = stat?.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number.parseInt(after?.[1] ?? '', 10);
    if (Number.isFinite(ppid)) parent.set(Number(name), ppid);
  }
  return descendants(parent, pids);
}

/** `pids` and everything below them. `parent` gives the parent of each process. */
export function descendants(
  parent: ReadonlyMap<number, number>,
  pids: readonly number[],
): Set<number> {
  const set = new Set(pids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of parent) {
      if (!set.has(pid) && set.has(ppid)) {
        set.add(pid);
        grew = true;
      }
    }
  }
  return set;
}

export async function listeningSockets(
  procRoot: string,
  pids: readonly number[],
  options: { descendants?: boolean } = {},
): Promise<ListeningSocket[]> {
  const byInode = await listeners(procRoot);
  if (byInode.size === 0 || pids.length === 0) return [];
  const out: ListeningSocket[] = [];
  const owners =
    options.descendants === false ? new Set(pids) : await withDescendants(procRoot, pids);
  for (const pid of owners) {
    const fdDir = join(procRoot, String(pid), 'fd');
    for (const fd of await fsp.readdir(fdDir).catch(() => [] as string[])) {
      const link = await fsp.readlink(join(fdDir, fd)).catch(() => '');
      const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1];
      const l = inode ? byInode.get(inode) : undefined;
      if (l) {
        out.push({ ...l, pid });
        byInode.delete(l.inode);
      }
    }
  }
  return out.sort((a, b) => a.port - b.port);
}

/** Every loopback/any-address listener port (no pid filter), for the frozen port signature. */
export async function allListeningPorts(procRoot: string): Promise<number[]> {
  const ports = new Set<number>();
  for (const l of (await listeners(procRoot)).values()) ports.add(l.port);
  return [...ports].sort((a, b) => a - b);
}

/**
 * Every TCP listener on this machine, whoever owns it (address and port; L03 §5.11 loopback rule,
 * adv-m3 tools #4: a port another process also listens on is never the session's own server).
 */
export async function allListeners(procRoot: string): Promise<Listener[]> {
  return [...(await listeners(procRoot)).values()];
}

/** Terminal samples cannot grant access to loopback resources. */
export async function terminalListeners(
  procRoot: string,
  roots: readonly number[],
): Promise<OwnedListener[]> {
  await fsp.access(join(procRoot, 'net', 'tcp'), fsp.constants.R_OK);
  const sockets = await listeningSockets(procRoot, roots);
  return Promise.all(
    sockets.map(async ({ pid, port }) => {
      const name = await fsp.readFile(join(procRoot, String(pid), 'comm'), 'utf8').catch(() => '');
      return { pid, port, label: name.trim() || String(pid) };
    }),
  );
}

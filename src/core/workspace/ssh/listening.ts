import type { HostDriver } from '../../hosts';
import { KodaError } from '../../kernel';
import { descendants, parseProcNet } from '../local/listening';
import type { ListeningSocket, OwnedListener } from '../ports';

/**
 * Which programs of a host wait for connections (L24b §5.5). Linux tells it in `/proc`, so nothing
 * has to be installed there. Other systems have `lsof` or `sockstat`, and `ps` for the families.
 */

/** Each part begins with a line of this. No program prints it: nothing here is its output. */
const PART = '%% koda %%';

/**
 * A socket is found by its number, and only in processes that this user may look into. The host
 * picks what counts: a busy one has thousands of connections.
 */
const LINUX = `awk '$4 == "0A"' /proc/net/tcp /proc/net/tcp6 2> /dev/null
echo '${PART}'
cat /proc/[0-9]*/stat 2> /dev/null | sed -n 's/^\\([0-9]*\\) (\\(.*\\)) . \\([0-9]*\\) \\([0-9]*\\) .*/\\1 \\3 \\4 \\2/p'
echo '${PART}'
ls -l /proc/[0-9]*/fd 2> /dev/null | sed -n -e 's|^/proc/\\([0-9]*\\)/fd:$|p \\1|p' -e 's|^.*socket:\\[\\([0-9]*\\)\\]$|s \\1|p' | awk '$1 == "p" { p = $0; next } { if (p != "") print p; p = ""; print }'
`;
const OTHERS = `PATH=$PATH:/usr/sbin:/sbin
if command -v lsof > /dev/null 2>&1; then lsof -nP -iTCP -sTCP:LISTEN -Fpn 2> /dev/null
else sockstat -46lq 2> /dev/null | awk '{ print "p" $3; print "n" $6 }'; fi
echo '${PART}'
ps -axo pid= -o ppid= -o pgid= -o comm=
`;

interface Family {
  parent: number;
  pgid: number;
  name: string;
}
export interface HostListeners {
  sockets: ListeningSocket[];
  families: ReadonlyMap<number, Family>;
}

/** `123 1 123 a name`, one line for each program. */
function families(text: string): Map<number, Family> {
  const found = new Map<number, Family>();
  for (const line of text.split('\n')) {
    const [, pid, parent, pgid, name] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line) ?? [];
    if (pid && name)
      found.set(Number(pid), {
        name: name.trimEnd().split('/').pop() ?? name,
        parent: Number(parent),
        pgid: Number(pgid),
      });
  }
  return found;
}

function linuxSockets(tables: string, owners: string): ListeningSocket[] {
  const byInode = new Map(parseProcNet('\n' + tables).map((entry) => [entry.inode, entry]));
  const sockets: ListeningSocket[] = [];
  let pid = 0;
  for (const line of owners.split('\n')) {
    const [kind, value = ''] = line.split(' ');
    if (kind === 'p') pid = Number(value);
    const socket = kind === 's' ? byInode.get(value) : undefined;
    if (!socket) continue;
    sockets.push({ ...socket, pid });
    byInode.delete(value);
  }
  // Somebody else's program: its port is taken, and who has it stays open.
  for (const socket of byInode.values()) sockets.push({ ...socket, pid: 0 });
  return sockets;
}

/** `p123` and then `n127.0.0.1:80`, one line each. */
function otherSockets(text: string): ListeningSocket[] {
  const sockets: ListeningSocket[] = [];
  let pid = 0;
  for (const line of text.split('\n')) {
    if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
    const [, address, port] = /^n(.*):(\d+)$/.exec(line) ?? [];
    if (address === undefined) continue;
    sockets.push({
      inode: '',
      pid,
      port: Number(port),
      address: address === '*' ? '0.0.0.0' : address.replace(/^\[(.*)\]$/, '$1'),
    });
  }
  return sockets;
}

export async function hostListeners(driver: HostDriver): Promise<HostListeners> {
  if (driver.native) {
    const { sockets, processes } = await driver.native.listeners();
    return {
      sockets: sockets.map((socket) => ({ ...socket, inode: '' })),
      families: new Map(
        // Windows has no groups. A process stands for itself.
        processes.map(({ pid, parent, name }) => [pid, { parent, pgid: pid, name }]),
      ),
    };
  }
  const linux = driver.os === 'linux';
  const { signal } = new AbortController();
  const { stdout, code } = await driver.script(linux ? LINUX : OTHERS, {
    timeoutMs: 15_000,
    maxBytes: 4 * 1024 * 1024,
    signal,
  });
  const parts = stdout.split(PART + '\n');
  if (code !== 0 || parts.length !== (linux ? 3 : 2)) throw new KodaError('tool.unavailable');
  const [first = '', second = '', third = ''] = parts;
  return linux
    ? { sockets: linuxSockets(first, third), families: families(second) }
    : { sockets: otherSockets(first), families: families(second) };
}

/** Who of `roots` and their families listens. Each entry names the root that it belongs to. */
export function ownedBy(
  { sockets, families }: HostListeners,
  hostId: string,
  roots: readonly number[],
): (OwnedListener & { socket: ListeningSocket })[] {
  const parent = new Map([...families].map(([pid, family]) => [pid, family.parent]));
  return roots.flatMap((rootPid) => {
    // Without the helper a terminal is led by the login shell, and its program has that group.
    const group = families.get(rootPid)?.pgid;
    const pids = descendants(parent, [rootPid]);
    return sockets
      .filter(({ pid }) => pids.has(pid))
      .map((socket) => {
        const { pid, port, address } = socket;
        const family = families.get(pid);
        const groupOf = (pgid = pid) => (pgid === group ? rootPid : pgid);
        return {
          pid,
          port,
          label: family?.name || String(pid),
          binding: { hostId, rootPid, pgid: groupOf(family?.pgid), address },
          socket,
        };
      });
  });
}

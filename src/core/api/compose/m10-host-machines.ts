import { text } from 'node:stream/consumers';
import type { ProcessSpawner } from '../../processes';
import type { HostDriver } from '../../hosts';
import { KodaError } from '../../kernel';
import { remoteMachine, type RemoteHost } from '../../runtimes';
import { rulesOf } from '../../workspace';
import type { HostRunsService } from './m10-host-runs';
import { streamsOf } from './m10-host-streams';
import type { HostTerminals } from './m10-terminals';
import type { HostLinks } from './m10-hosts';
import { servesWork } from './m10-host-use';
import type { Kernel } from './types';

/** Each SSH host as a computer that has agent CLIs of its own (L05 §5.14.4, L24b §5.31). */

export interface HostMachineDeps {
  hosts: Pick<HostLinks, 'links' | 'rows' | 'drivers' | 'forwards'>;
  runs: Pick<HostRunsService, 'workspaceOf'>;
  terminals: Pick<HostTerminals, 'signInForward'>;
}
interface Installs {
  hostUp(hostId: string): Promise<void>;
}

const offline = () => new KodaError('host.offline');

export function hostMachines(k: Kernel, deps: HostMachineDeps) {
  const { links, rows, drivers, forwards } = deps.hosts;
  const machines = new Map<string, ReturnType<typeof build>>();

  function build(hostId: string) {
    const caps = () => rows.find(hostId)?.capabilities;
    /** The driver of the last connection. It says where things are, also when that is over. */
    let last: HostDriver | undefined;
    let hook = false;
    /** What the server of the host said when a CLI asked for its way back (L05 §5.14.2 item 6). */
    let refused = false;

    async function driver(): Promise<HostDriver> {
      if (!servesWork(rows.find(hostId))) throw offline();
      return drivers.of(hostId).driver();
    }
    const spawner: ProcessSpawner = {
      async spawn({ command, args, cwd, env, owner }) {
        const id = k.ids.next('prc');
        const workspace = deps.runs.workspaceOf(hostId, {
          // It opens no file through Koda.
          guard: () => 'outside_scope',
          principal: null,
          program: { id, env },
        });
        const proc = await workspace.spawn([command, ...args], {
          cwd,
          env: {},
          signal: new AbortController().signal,
          timeoutMs: 0,
          stdin: 'pipe',
          stdoutOnly: true,
          owner,
          streaming: true,
          sandboxed: false,
        });
        return streamsOf(proc, id);
      },
    };
    const host: RemoteHost = {
      get platform() {
        const os = caps()?.os;
        if (caps()?.platform === 'windows') return 'win32';
        return os === undefined ? '' : os.startsWith('Darwin') ? 'darwin' : 'linux';
      },
      home() {
        const home = last?.home ?? caps()?.folders?.home;
        if (!home) throw offline();
        return home;
      },
      folder() {
        if (last) return rulesOf(last.scratch).dirname(last.scratch);
        const namespace = rows.find(hostId)?.namespace;
        if (!namespace) throw offline();
        return rulesOf(host.home()).join(host.home(), '.koda', 'n', namespace);
      },
      shell: () => caps()?.shell || '/bin/sh',
      async learn() {
        const now = await driver();
        if (now === last) return;
        hook = (await now.hook()) !== undefined;
        refused = false;
        last = now;
      },
      unbridged() {
        // The bridge of an agent there is in the Core of that host.
        if (rows.find(hostId)?.mode === 'remote-core') return null;
        if (!hook) return 'runtime.helper_unavailable';
        const ways = caps()?.forwards;
        const open = !refused && !!ways && (ways.streamLocal || ways.remoteTcp);
        return open ? null : 'runtime.bridge_forward_refused';
      },
      async script(body, args) {
        const now = await driver();
        const argv = ['/bin/sh', '-c', body, 'sh', ...args];
        const channel = await now.run({ argv, cwd: now.home, env: {} }, { class: 'short' });
        channel.stderr.resume();
        const [said, { code }] = await Promise.all([text(channel.stdout), channel.exited]);
        if (code !== 0) throw new KodaError('runtime.not_executable');
        return said;
      },
      async native() {
        const { native, files } = await driver();
        if (!native) throw new KodaError('host.unsupported_platform', { params: { target: '' } });
        const { find, folder, erase, sweep } = native;
        return {
          ...{ find, folder, erase, sweep },
          async file(path) {
            const at = (await files.stat(path))?.kind === 'file' && (await files.realpath(path));
            const now = at && (await files.stat(at));
            return at && now ? { path: at, stamp: `${now.size}:${now.mtimeMs}` } : null;
          },
          read: (path, length) => files.read(path, { offset: 0, length }),
        };
      },
      spawner,
      lend: (port) => lend(hostId, port),
      forward: deps.terminals.signInForward,
    };
    const machine = remoteMachine(host, { clock: k.clock, uuid: () => crypto.randomUUID() });
    return {
      machine,
      refuse(): void {
        refused = true;
      },
    };
  }
  function of(hostId: string) {
    let known = machines.get(hostId);
    if (!known) machines.set(hostId, (known = build(hostId)));
    return known;
  }

  /** A port that a CLI of the host opened for its SDK. It closes with the link too. */
  async function lend(hostId: string, remotePort: number) {
    const { localPort: port, close } = await forwards.lend({ hostId, remotePort, owner: 'work' });
    return { port, close: () => Promise.resolve(close()) };
  }

  const logins = k.db.conn
    .prepare("select id from provider_credentials where kind='cli' and host_id = ?")
    .pluck();
  let off: (() => void) | undefined;
  const logger = k.logger.child({ module: 'runtimes' });

  return {
    /** Never fails: what is asked of a host that is not there fails instead. */
    of: (hostId: string) => of(hostId).machine,
    lend,
    /** The host has a way back according to its probe, and its server refused both. */
    refuse: (hostId: string) => of(hostId).refuse(),
    unbridged: (hostId: string) => of(hostId).machine.unbridged?.() ?? null,
    start(installs: Installs): void {
      off ??= links.onStatus((hostId, now, before) => {
        if (now.state !== 'online' || before.state === 'online') return;
        if (!rows.find(hostId)?.capabilities?.folders) return;
        void (async () => {
          await of(hostId).machine.sweep(logins.all(hostId) as string[]);
          await installs.hostUp(hostId);
        })().catch((error: unknown) => {
          logger.info('the agent CLIs of a host were not looked at', { hostId, error });
        });
      });
    },
    close(): void {
      off?.();
      for (const { machine } of machines.values()) machine.close();
    },
  };
}
export type HostMachines = ReturnType<typeof hostMachines>;

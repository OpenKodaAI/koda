import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { build } from 'vite';
import { fakePortal, privateBus, type PortalScript } from '../../src/driver/wayland/testing';
import { Drivers, type DriverProcess } from '../../src/main/computer/drivers';

export { option, script } from '../../src/driver/wayland/testing';

/**
 * The real driver process on a private session bus with a portal that answers as told, started and
 * killed by the real `Drivers` of main (tests only). Only the pipe is another one: Electron gives
 * a utility process `parentPort`, and here Node's own channel stands in for it.
 */

const ROOT = resolve(import.meta.dirname, '../..');

/** Runs in the driver before its entry. `{ core }` goes over the port of the Core. */
const PARENT_PORT = `
let port;
const parent = [];
process.parentPort = {
  on: (_, listener) => parent.push(listener),
  postMessage: (main) => process.send({ main }),
};
process.on('message', ({ main, attach, core }) => {
  if (core !== undefined) return port?.message?.({ data: core });
  const ports = [];
  if (attach) {
    port = {};
    ports.push({
      on: (event, listener) => (port[event] = listener),
      postMessage: (value) => process.send({ core: value }),
      start() {},
    });
  }
  for (const listener of parent) listener({ data: main, ports });
});
process.on('disconnect', () => process.exit(0));
`;

let built: Promise<string> | undefined;
function entry(): Promise<string> {
  if (built) return built;
  // Inside the project, so that the packages of the driver are found.
  const parent = join(ROOT, 'out/test-readers');
  mkdirSync(parent, { recursive: true });
  const out = mkdtempSync(join(parent, 'driver-'));
  built = build({
    root: ROOT,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    resolve: { alias: { '@koda/contracts': resolve(ROOT, 'src/contracts') } },
    build: {
      ssr: resolve(ROOT, 'src/driver/entry.ts'),
      outDir: out,
      rollupOptions: { output: { entryFileNames: 'driver.mjs' } },
    },
  }).then(() => join(out, 'driver.mjs'));
  return built;
}
export async function removeDriver(): Promise<void> {
  if (built) rmSync(resolve(await built, '..'), { recursive: true, force: true });
  built = undefined;
}

/** As Electron does it: a message to a process that just ended is lost and no error. */
const gone = () => undefined;

export async function waylandDesktop(told: PortalScript | null) {
  const file = await entry();
  const bus = await privateBus();
  const portal = told && (await fakePortal(bus, told));
  const children: ChildProcess[] = [];
  /** Everything the driver said, to look for what it must not say. */
  const said: string[] = [];
  let toCore: (epoch: number, port: MessagePort) => void = () => undefined;

  const drivers = new Drivers<MessagePort>({
    clock: {
      now: () => Date.now(),
      monotonic: () => Math.floor(performance.now()),
      setTimer(ms, work) {
        const timer = setTimeout(work, ms);
        return () => clearTimeout(timer);
      },
    },
    channel() {
      const { port1, port2 } = new MessageChannel();
      return { core: port1, driver: port2 };
    },
    toCore: ({ driverEpoch }, port) => toCore(driverEpoch, port),
    windows: () => ({ bounds: null, focused: false }),
    log: (line) => void said.push(line),
    fork(events): DriverProcess<MessagePort> {
      const child = spawn(
        process.execPath,
        ['--import', `data:text/javascript,${encodeURIComponent(PARENT_PORT)}`, file],
        {
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env: { ...bus.env, XDG_SESSION_TYPE: 'wayland' },
        },
      );
      children.push(child);
      child.stdout?.on('data', (part: Buffer) => said.push(part.toString()));
      child.stderr?.on('data', (part: Buffer) => said.push(part.toString()));
      let port: MessagePort | undefined;
      child.on('message', ({ main, core }: { main?: unknown; core?: unknown }) => {
        if (core === undefined) events.message(main);
        else port?.postMessage(core);
      });
      child.once('exit', () => {
        port?.close();
        events.exit();
      });
      return {
        post(message, [given] = []) {
          if (given) {
            port = given;
            given.on('message', (core) => child.connected && child.send({ core }, gone));
          }
          if (child.connected) child.send({ main: message, attach: given !== undefined }, gone);
        },
        kill: () => void child.kill('SIGKILL'),
      };
    },
  });

  return {
    bus,
    portal,
    drivers,
    children,
    said,
    onPort: (listener: typeof toCore) => void (toCore = listener),
    async stop() {
      for (const child of children) child.kill('SIGKILL');
      portal?.stop();
      await bus.stop();
    },
  };
}
export type WaylandDesktop = Awaited<ReturnType<typeof waylandDesktop>>;

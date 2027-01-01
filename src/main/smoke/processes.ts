import { existsSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { MessageChannelMain, utilityProcess } from 'electron';
import { selectBaseEnvironment } from '@koda/contracts/security/child-env';
import * as z from 'zod';
import { forkDriver } from '../computer/fork-driver';
import { wait } from './core';
import type { SmokeStep } from './report';
import type { Step } from './runner';

const environment = () => selectBaseEnvironment(process.env, process.platform, []);

const ModuleMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), name: z.string() }),
  z.object({
    type: z.literal('end'),
    name: z.string(),
    ok: z.boolean(),
    skipped: z.literal(true).optional(),
    saw: z.string().optional(),
    error: z.string().optional(),
  }),
  z.object({ type: z.literal('done') }),
]);

/** Loads the modules in a process of their own. The last one that started has the blame for its end. */
export const modulesStep = (folder: string): Step => ({
  name: 'modules',
  run: () =>
    new Promise((resolve) => {
      const child = utilityProcess.fork(join(import.meta.dirname, 'smoke-modules.js'), [], {
        serviceName: 'Koda Smoke',
        stdio: 'ignore',
        env: environment(),
      });
      const steps: SmokeStep[] = [];
      let on = 'modules';
      let from = performance.now();
      let ended = false;
      child.on('message', (raw: unknown) => {
        const message = ModuleMessage.parse(raw);
        if (message.type === 'start') {
          on = message.name;
          from = performance.now();
        } else if (message.type === 'end') {
          const { type: _, ...step } = message;
          steps.push({ ...step, ms: Math.round(performance.now() - from) });
        } else {
          ended = true;
          child.kill();
          resolve(steps);
        }
      });
      child.once('exit', (code) => {
        if (ended) return;
        const ms = Math.round(performance.now() - from);
        const error = `its process ended with code ${code}`;
        resolve([...steps, { name: on, ok: false, ms, error }]);
      });
      child.postMessage({ type: 'modules', folder });
    }),
});

const PtyMessage = z.object({
  op: z.string(),
  data: z.string().optional(),
  pid: z.number().optional(),
});
const JOB = 'job.txt';
/** The echo is a text that was not typed. The job writes on until somebody ends it. */
const SHELLS = {
  posix: {
    command: '/bin/sh',
    job: `(while :; do echo x >> ${JOB}; sleep 0.2; done) &`,
    echo: 'echo koda-$((40 + 2))',
    expected: 'koda-42',
    enter: '\n',
  },
  win32: {
    command: 'cmd.exe',
    job: `start /b cmd /c "for /l %i in (0,0,1) do @(echo x>>${JOB}& ping -n 2 127.0.0.1>nul)"`,
    echo: 'echo koda-%OS%',
    expected: 'koda-Windows_NT',
    enter: '\r',
  },
} as const;

/**
 * A terminal of the PTY host: it echoes, and its end takes a background job along. On Windows that
 * is the console list which the host reads itself since `RunAsNode` is off (R4085).
 */
export const terminalStep = (folder: string): Step => ({
  name: 'node-pty',
  async run() {
    const shell = SHELLS[process.platform === 'win32' ? 'win32' : 'posix'];
    const child = utilityProcess.fork(join(import.meta.dirname, 'pty-host.js'), [], {
      serviceName: 'Koda PTY',
      stdio: ['ignore', 'ignore', 'pipe'],
      env: environment(),
    });
    let said = '';
    child.stderr?.on(
      'data',
      (text: Buffer) => (said = `${said}${text.toString()}`.slice(0, 1_000)),
    );
    const { port1: port, port2 } = new MessageChannelMain();
    let output = '';
    let over: string | undefined;
    child.once('exit', (code) => (over ??= `the PTY host ended with code ${code}`));
    port.on('message', ({ data }) => {
      const message = PtyMessage.parse(data);
      if (message.op === 'output') output += message.data ?? '';
      if (message.op === 'failed' || message.op === 'exit') over ??= `the terminal ${message.op}`;
    });
    port.start();
    child.postMessage({ type: 'attach' }, [port2]);
    const until = async (found: () => boolean) => {
      while (!found() && over === undefined) await wait(50);
      if (!found()) throw new Error(said ? `${over}: ${said}` : over);
    };
    const size = () => {
      const file = join(folder, JOB);
      return existsSync(file) ? statSync(file).size : 0;
    };
    try {
      const env = environment();
      const view = { cols: 80, rows: 24, scrollback: 100 };
      port.postMessage({
        id: 1,
        op: 'spawn',
        ...view,
        command: shell.command,
        args: [],
        cwd: folder,
        env,
      });
      const type = (line: string) =>
        port.postMessage({ id: 1, op: 'write', data: line + shell.enter });
      type(shell.job);
      type(shell.echo);
      await until(() => output.includes(shell.expected) && size() > 0);
      port.postMessage({ id: 1, op: 'kill' });
      await wait(1_500);
      const then = size();
      await wait(2_500);
      if (size() !== then) throw new Error('a background job outlived its terminal');
      return 'echo read, background job gone';
    } finally {
      port.close();
      child.kill();
    }
  },
});

/** The process that moves the pointer starts and answers. It moves nothing: nobody opened it. */
export const driverStep: Step = {
  name: 'computer-driver',
  run: () =>
    new Promise((resolve, reject) => {
      const driver = forkDriver({
        message(message) {
          if (z.object({ type: z.literal('released') }).safeParse(message).success) {
            resolve('answered');
            driver.kill();
          }
        },
        exit: () => reject(new Error('the driver ended')),
      });
      driver.post({ type: 'releaseAll' });
    }),
};

/** How every client of a session bus begins. */
const HELLO = '\0AUTH EXTERNAL ';

/**
 * On Wayland the driver speaks to the desktop over the session bus. No build machine has such a
 * desktop, so a socket of our own is the bus: the first words of the driver show that this half of
 * it is in the package and runs (R5408).
 */
export const waylandStep = (folder: string): Step => ({
  name: 'computer-driver-wayland',
  run: async () => {
    const path = join(folder, 'bus');
    const bus = createServer();
    await new Promise<void>((resolve, reject) => {
      bus.once('error', reject);
      bus.listen(path, resolve);
    });
    let driver: ReturnType<typeof forkDriver> | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        bus.once('connection', (socket) => {
          let words = '';
          socket.once('error', reject);
          socket.on('data', (some) => {
            words += some.toString('latin1');
            // They can come one after another.
            if (HELLO.startsWith(words)) return;
            socket.destroy();
            if (words.startsWith(HELLO)) resolve('asked the bus');
            else reject(new Error(`the driver said ${JSON.stringify(words.slice(0, 40))}`));
          });
        });
        driver = forkDriver(
          { message: () => undefined, exit: () => reject(new Error('the driver ended')) },
          {
            ...process.env,
            XDG_SESSION_TYPE: 'wayland',
            DBUS_SESSION_BUS_ADDRESS: `unix:path=${path}`,
          },
        );
        driver.post({ type: 'selfTest', id: 1 });
      });
    } finally {
      driver?.kill();
      bus.close();
    }
  },
});

import { KodaError, type Clock } from '../kernel';
import { forkPtyHost } from '../processes';
import { buildChildEnv } from '../secrets';
import type { StreamingProcess, StreamingSpawner } from '../workspace';
import type { PtyBridge, PtyPort } from './ports';
import { PtyCommand, PtyReply, portData } from './wire';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
type Request = Parameters<StreamingSpawner['spawn']>[0];
type Screen = { seq: number; data: string };
const failure = () => new KodaError('terminal.spawn_failed');
function session(clock: Clock, id: number, port: PtyPort, remove: () => void) {
  const ready = deferred<StreamingProcess>();
  const done = deferred<{ exitCode: number | null; signal: null }>();
  const snapshots = new Map<number, ReturnType<typeof deferred<Screen>>>();
  let ticket = 0,
    closed = false,
    exited = false;
  const queue: Buffer[] = [];
  let wake: (() => void) | undefined;
  const send = (message: object) => {
    if (closed) return false;
    try {
      port.postMessage({ id, ...message });
      return true;
    } catch {
      disconnect();
      return false;
    }
  };
  function input(message: object) {
    if (exited || !send(message)) throw new KodaError('terminal.exited');
  }
  async function* output() {
    while (!exited || queue.length) {
      const chunk = queue.shift();
      if (!chunk) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      yield chunk;
      send({ op: 'ack', bytes: chunk.length });
    }
  }
  function exit(code: number | null) {
    exited = true;
    done.resolve({ exitCode: code, signal: null });
    wake?.();
  }
  function disconnect() {
    if (closed) return;
    closed = true;
    remove();
    ready.reject(failure());
    for (const pending of snapshots.values()) pending.reject(failure());
    snapshots.clear();
    exit(null);
  }
  function release() {
    send({ op: 'release' });
    disconnect();
  }
  const kill = () => {
    if (!exited) send({ op: 'kill' });
  };
  const cancel = clock.setTimer(10000, release);
  const promise = ready.promise.finally(cancel);
  function receive(msg: PtyReply) {
    switch (msg.op) {
      case 'ready':
        ready.resolve({
          pid: msg.pid,
          pgid: process.platform === 'win32' ? null : msg.pid,
          processId: 'pty-' + id,
          stdout: null,
          stderr: null,
          stdin: null,
          exited: done.promise,
          output: output(),
          write(data) {
            input({ op: 'write', data: Buffer.from(data).toString() });
          },
          endInput() {
            input({ op: 'write', data: '\x04' });
          },
          kill,
          async stop() {
            kill();
            await done.promise;
            return { escalated: true };
          },
          pty: {
            pause: () => send({ op: 'pause' }),
            resume: () => send({ op: 'resume' }),
            dispose: release,
            resize: (size) => input({ op: 'resize', cols: size.cols, rows: size.rows }),
            snapshot(lines) {
              if (closed) return Promise.reject(failure());
              const request = ++ticket;
              const pending = deferred<Screen>();
              snapshots.set(request, pending);
              const timer = clock.setTimer(5000, () => pending.reject(failure()));
              send({ op: 'snapshot', ticket: request, ...(lines === undefined ? {} : { lines }) });
              return pending.promise.finally(() => {
                timer();
                snapshots.delete(request);
              });
            },
          },
        });
        break;
      case 'output':
        queue.push(Buffer.from(msg.data));
        wake?.();
        break;
      case 'snapshot':
        snapshots.get(msg.ticket)?.resolve(msg.value);
        break;
      case 'exit':
        exit(msg.code);
        break;
      case 'failed':
        disconnect();
        break;
    }
  }
  return { disconnect, receive, promise };
}
export function createDesktopPtyBridge(clock: Clock, open?: () => PtyPort) {
  let visible = true;
  let current: PtyPort | undefined,
    epoch = 0,
    id = 0,
    stopped = false;
  const sessions = new Map<number, ReturnType<typeof session>>();
  const waiting = new Set<() => void>();
  function wake() {
    for (const resume of waiting) resume();
    waiting.clear();
  }
  function waitForPort(signal?: AbortSignal) {
    return new Promise<void>((resolve) => {
      const resume = () => {
        cancel();
        signal?.removeEventListener('abort', resume);
        waiting.delete(resume);
        resolve();
      };
      const cancel = clock.setTimer(10000, resume);
      waiting.add(resume);
      signal?.addEventListener('abort', resume, { once: true });
    });
  }
  function drop() {
    const port = current;
    current = undefined;
    for (const client of sessions.values()) client.disconnect();
    port?.close();
  }
  function attach(generation: number, port: PtyPort) {
    if (stopped || generation <= epoch) {
      port.close();
      return;
    }
    drop();
    epoch = generation;
    current = port;
    port.on('close', () => {
      if (current === port) drop();
    });
    port.on('message', (event) => {
      if (current !== port) return;
      const msg = PtyReply.safeParse(portData(event));
      if (!msg.success) {
        drop();
        return;
      }
      if (msg.data.op === 'visible') visible = msg.data.visible;
      else sessions.get(msg.data.id)?.receive(msg.data);
    });
    port.start?.();
    wake();
  }
  async function spawn(request: Request) {
    if (!request.pty || request.sandboxed || request.profile || request.owner !== 'terminal')
      throw new KodaError('tool.invalid_input');
    if (request.pty.signal?.aborted) throw failure();
    if (!current && !stopped && open) attach(epoch + 1, open());
    if (!current && !stopped) await waitForPort(request.pty.signal);
    if (!current || request.pty.signal?.aborted) throw failure();
    const key = ++id;
    const {
      command,
      args,
      env,
      cwd,
      pty: { cols, rows, scrollback = 10000 },
    } = request;
    const commandFrame = PtyCommand.safeParse({
      op: 'spawn',
      id: key,
      command,
      args,
      env,
      cwd,
      cols,
      rows,
      scrollback,
    });
    if (!commandFrame.success) throw failure();
    const client = session(clock, key, current, () => sessions.delete(key));
    sessions.set(key, client);
    try {
      current.postMessage(commandFrame.data);
    } catch {
      drop();
    }
    return client.promise;
  }
  return {
    spawn,
    visible: () => visible,
    attach,
    close() {
      stopped = true;
      wake();
      drop();
    },
  };
}
export function createNodePtyBridge(
  clock: Clock,
  source: Readonly<NodeJS.ProcessEnv>,
  entry?: string,
  disclaim?: string,
): PtyBridge {
  const env = buildChildEnv({ consumer: 'user-terminal', source, platform: process.platform });
  let next = 0,
    delay = 500;
  return createDesktopPtyBridge(clock, () => {
    const started = clock.now();
    if (started < next) throw failure();
    const port = forkPtyHost(env, entry, disclaim);
    port.on('close', () => {
      if (clock.now() - started >= 600000) delay = 500;
      next = clock.now() + delay;
      delay = Math.min(30000, delay * 2);
    });
    return port;
  });
}

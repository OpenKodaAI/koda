import type * as native from 'node-pty';
import { createRequire } from 'node:module';
import { PtyCommand, portData, type PtyReply, type PtyPort } from '../api/pty';
import { terminalScreen, type Clock } from '../kernel';
import { readConsoleHere } from './console-list';
import { endSession, holdTerminal } from './terminal-session';

// The package has a CommonJS entry point and the native addon remains outside the archive.
const load = createRequire(import.meta.url);
const { spawn } = load('node-pty') as typeof native;

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function run(
  clock: Clock,
  cmd: Extract<PtyCommand, { op: 'spawn' }>,
  send: (msg: PtyReply) => void,
) {
  const { id, command, args, cwd, env, cols, rows, scrollback } = cmd;
  const pty = spawn(command, args, {
    cwd,
    env,
    cols,
    rows,
    name: 'xterm-256color',
    useConpty: true,
  });
  readConsoleHere(pty);
  const release = holdTerminal(pty);
  let disposed = false,
    ended = false;
  const screen = terminalScreen(clock, {
    cols,
    rows,
    scrollback,
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    running: () => running(pty.pid),
    emit: (data) => send({ op: 'output', id, data }),
  });
  pty.onData((data) => screen.push(data));
  pty.onExit(({ exitCode, signal }) => {
    ended = true;
    release();
    if (disposed) return;
    screen.settled(() => send({ op: 'exit', id, code: signal ? null : (exitCode ?? null) }));
  });
  function resize(cols: number, rows: number) {
    if (ended) return;
    screen.flush();
    try {
      pty.resize(cols, rows);
    } catch (error) {
      // ConPTY knows the exit code before the socket has drained and node-pty emits onExit.
      if (error instanceof Error && error.message === 'Cannot resize a pty that has already exited')
        return;
      throw error;
    }
    screen.resize(cols, rows);
  }
  function kill() {
    if (ended) return;
    endSession(pty.pid);
    pty.kill();
  }
  send({ op: 'ready', id, pid: pty.pid });
  return {
    handle(message: PtyCommand) {
      switch (message.op) {
        case 'write':
          if (!ended) pty.write(message.data);
          break;
        case 'resize':
          resize(message.cols, message.rows);
          break;
        case 'pause':
          screen.hold(true);
          break;
        case 'resume':
          screen.hold(false);
          break;
        case 'ack':
          screen.ack(message.bytes);
          break;
        case 'kill':
          kill();
          break;
        case 'snapshot':
          screen.snapshot(message.lines, (value) =>
            send({
              op: 'snapshot',
              id,
              ticket: message.ticket,
              value: { kind: 'snapshot', ...value },
            }),
          );
          break;
      }
    },
    dispose() {
      disposed = true;
      screen.dispose();
      kill();
      release();
    },
  };
}
export function servePty(clock: Clock, port: PtyPort, exit: () => void) {
  const children = new Map<number, ReturnType<typeof run>>();
  function release(id: number) {
    const child = children.get(id);
    children.delete(id);
    child?.dispose();
  }
  port.on('close', () => {
    for (const id of children.keys()) release(id);
    exit();
  });
  port.on('message', (event) => {
    const parsed = PtyCommand.safeParse(portData(event));
    if (!parsed.success) {
      port.close();
      exit();
      return;
    }
    const command = parsed.data;
    const { id } = command;
    try {
      if (command.op === 'spawn') {
        if (!children.has(id))
          children.set(
            id,
            run(clock, command, (message) => port.postMessage(message)),
          );
      } else if (command.op === 'release') release(id);
      else children.get(id)?.handle(command);
    } catch {
      release(id);
      port.postMessage({ id, op: 'failed' });
    }
  });
  port.start?.();
}

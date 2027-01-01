import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { spawn as spawnPty } from 'node-pty';
import type { PseudoTtyInfo, ServerChannel, Session } from 'ssh2';
import { serveSftp } from './sftp';
import type { ExecRequest, FakeSshLog, FakeSshOptions } from './types';

/** One session channel: the environment, a command, a terminal or the file transfer. */

export interface SessionContext {
  options: FakeSshOptions;
  log: FakeSshLog;
  user: string;
  home: string;
  /** Everything a command started, so the end of a test leaves nothing behind. */
  children: Set<{ kill(): void }>;
}

/** Ends a command with what it started, as its own process group. */
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

/**
 * Windows has no `/bin/sh`. The server still says there which system it is, so keys, jumps, ports
 * and the end of a link are tested on a Windows desktop as well. It knows `echo` with one word, and no other command.
 */
const NO_SHELL = process.platform === 'win32';
const ECHO = /^echo (\w+)$/m;
const WHICH_SYSTEM = /^printf '(\S+ posix) %s\\n' "\$\(uname -s\)"$/m;

/**
 * What Koda asks of a terminal, which holds before its first byte is there. The library starts one
 * byte late when it reads the modes of a client, so its server never sees them. The container tests
 * have a server that does.
 */
const RAW = 'stty -echo -icanon -icrnl -isig -iexten -ixon';
const READY = '<ready>';

export function serveSession(session: Session, ctx: SessionContext): void {
  const { options, log, user, home, children } = ctx;
  const asked: Record<string, string> = {};
  const accepts = new Set(options.acceptEnv ?? ['LANG', 'LC_ALL']);
  const shell = options.shell ?? '/bin/sh';
  let pty: PseudoTtyInfo | undefined;
  let resize: ((cols: number, rows: number) => void) | undefined;
  let signal: ((name: string) => void) | undefined;

  const environment = (): Record<string, string> => ({
    HOME: home,
    USER: user,
    LOGNAME: user,
    SHELL: shell,
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    ...options.env,
    ...asked,
  });

  function ended(channel: ServerChannel, code: number | null, by?: string): void {
    if (channel.destroyed) return;
    if (by !== undefined) channel.exit(by.replace(/^SIG/, ''), false, '');
    else channel.exit(code ?? 255);
    // The end of the stream sends what is left, and then closes the channel.
    channel.end();
  }

  function answerWithoutShell(channel: ServerChannel, command: string): void {
    const answer = (script: string) => {
      const asked = WHICH_SYSTEM.exec(script)?.[1];
      const said = asked === undefined ? ECHO.exec(script)?.[1] : `${asked} Linux`;
      if (said !== undefined) channel.write(`${said}\n`);
      ended(channel, said === undefined ? 127 : 0);
    };
    if (ECHO.test(command)) return answer(command);
    let input = '';
    channel.on('data', (chunk: Buffer) => (input += chunk.toString('utf8')));
    channel.on('end', () => answer(input));
  }

  function runPlain(channel: ServerChannel, args: string[]): void {
    const child = spawn(shell, args, {
      cwd: home,
      env: environment(),
      detached: process.platform !== 'win32',
      stdio: 'pipe',
    });
    const entry = { kill: () => killGroup(child) };
    children.add(entry);
    signal = (name) => void child.kill(name as NodeJS.Signals);
    channel.pipe(child.stdin);
    child.stdin.on('error', () => undefined);
    // One piece at a time. When both outputs wait for room, `ssh2` forgets the errors, and at the end
    // it closes the channel without them. It also keeps the last piece of the output that waited, and
    // sends it again in the place of errors that wait later. OpenSSH does neither.
    let sent = Promise.resolve();
    const give = (from: Readable, to: Writable) =>
      from.on('data', (chunk: Buffer) => {
        from.pause();
        sent = sent.then(
          () =>
            new Promise((resolve) => {
              to.write(chunk, () => {
                Object.assign(channel, { _chunk: undefined, _chunkcb: undefined });
                from.resume();
                resolve();
              });
            }),
        );
      });
    give(child.stdout, channel);
    give(child.stderr, channel.stderr);
    // A command without a terminal is not told that its channel is gone: its pipes are.
    channel.on('close', () => {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    });
    child.on('error', () => ended(channel, 127));
    child.on('close', (code, by) => {
      children.delete(entry);
      void sent.then(() => ended(channel, code, by ?? undefined));
    });
  }

  function runTerminal(channel: ServerChannel, args: string[], info: PseudoTtyInfo): void {
    const first = ['-c', `${RAW}; printf '${READY}'; exec "$0" "$@"`, shell, ...args];
    let waiting: Buffer[] | null = [];
    const terminal = spawnPty('/bin/sh', first, {
      name: 'xterm-256color',
      cols: info.cols || 80,
      rows: info.rows || 24,
      cwd: home,
      env: environment(),
    });
    const entry = { kill: () => terminal.kill('SIGKILL') };
    children.add(entry);
    resize = (cols, rows) => terminal.resize(cols, rows);
    signal = (name) => terminal.kill(name);
    const give = (chunk: Buffer) => terminal.write(chunk.toString('utf8'));
    channel.on('data', (chunk: Buffer) => (waiting ? void waiting.push(chunk) : give(chunk)));
    let before = '';
    terminal.onData((text) => {
      if (!waiting) return void channel.write(text);
      before += text;
      const at = before.indexOf(READY);
      if (at < 0) return;
      const held = waiting;
      waiting = null;
      if (held.length > 0) give(Buffer.concat(held));
      const rest = before.slice(at + READY.length);
      if (rest) channel.write(rest);
    });
    // With a terminal the end of the channel is a hang-up.
    channel.on('close', () => children.has(entry) && terminal.kill('SIGHUP'));
    terminal.onExit(({ exitCode }) => {
      children.delete(entry);
      ended(channel, exitCode);
    });
  }

  function execute(channel: ServerChannel, command: string | null): void {
    channel.on('error', () => undefined);
    const text = command ?? '';
    log.commands.push({ user, command: text, pty: pty !== undefined, env: { ...asked } });
    const request: ExecRequest = {
      command: text,
      user,
      env: environment(),
      pty: pty !== undefined,
      stream: channel,
      stderr: { write: (chunk) => void channel.stderr.write(chunk) },
      exit: (code, by) => ended(channel, code, by),
      closed: new Promise((resolve) => channel.once('close', () => resolve())),
    };
    if (options.handlers?.some((handler) => handler(request))) return;
    if (NO_SHELL && options.shell === undefined) return answerWithoutShell(channel, text);
    const args = command === null ? [] : ['-c', command];
    if (pty) runTerminal(channel, args, pty);
    else runPlain(channel, args);
  }

  session
    .on('env', (accept, reject, { key, val }) => {
      const taken = accepts.has(key);
      log.requests.push(`env:${key}`);
      if (taken) asked[key] = val;
      // A client that asks for no answer gets neither function.
      (taken ? accept : reject)?.();
    })
    .on('pty', (accept, _reject, info) => {
      log.requests.push('pty-req');
      pty = info;
      accept?.();
    })
    .on('window-change', (accept, _reject, { cols, rows }) => {
      resize?.(cols, rows);
      accept?.();
    })
    .on('signal', (accept, _reject, info) => {
      signal?.(`SIG${info.name.replace(/^SIG/, '')}`);
      accept?.();
    })
    .on('auth-agent', (_accept, reject) => {
      log.requests.push('auth-agent-req@openssh.com');
      reject?.();
    })
    .on('x11', (_accept, reject) => {
      log.requests.push('x11-req');
      reject?.();
    })
    .on('exec', (accept, _reject, { command }) => execute(accept(), command))
    .on('shell', (accept) => execute(accept(), null))
    .on('sftp', (accept, reject) => {
      log.requests.push('sftp');
      if (options.sftp === false) return void reject();
      serveSftp(accept(), home);
    })
    .on('error', () => undefined);
}

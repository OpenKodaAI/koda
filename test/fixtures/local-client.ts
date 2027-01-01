import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { delimiter } from 'node:path';
import type * as native from 'node-pty';

/** What Koda gives the OpenSSH client of this computer: processes and terminals, without a table. */

const { spawn: openPty } = createRequire(import.meta.url)('node-pty') as typeof native;

interface Request {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
}

export function localClient(env: Record<string, string>, cwd: string) {
  const started: Request[] = [];
  let running = 0;
  const base = { PATH: process.env['PATH'] ?? ['/usr/bin', '/bin'].join(delimiter), ...env };
  return {
    /** Every command, in order. */
    started,
    running: () => running,
    client: {
      cwd,
      env: () => ({ ...base }),
      platform: process.platform,
      spawner: {
        spawn(request: Request & { stdin?: 'pipe' | 'ignore' }) {
          started.push(request);
          // As in Koda: a group and a session of its own, so it has no terminal.
          const child = spawn(request.command, request.args, {
            cwd: request.cwd,
            env: request.env,
            detached: true,
            stdio: [request.stdin ?? 'pipe', 'pipe', 'pipe'],
          });
          running += 1;
          const exited = new Promise<{ exitCode: number | null; signal: string | null }>(
            (resolve) => {
              child.on('error', () => resolve({ exitCode: null, signal: null }));
              child.on('exit', (exitCode, signal) => {
                running -= 1;
                resolve({ exitCode, signal });
              });
            },
          );
          // As in Koda: the whole group.
          const kill = (signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') => {
            if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null)
              return;
            try {
              process.kill(-child.pid, signal);
            } catch (error) {
              // It has just ended and Node does not know yet. macOS says EPERM for such a group.
              const code = (error as NodeJS.ErrnoException).code;
              if (code !== 'ESRCH' && code !== 'EPERM') throw error;
            }
          };
          return Promise.resolve({
            processId: String(child.pid),
            pid: child.pid ?? 0,
            kill,
            exited,
            stdin: child.stdin,
            stdout: child.stdout,
            stderr: child.stderr,
            async stop() {
              kill('SIGKILL');
              await exited;
              return { escalated: true };
            },
          });
        },
      },
      terminal({ command, args, cwd: at, env: own, cols, rows }: Request & Size) {
        const pty = openPty(command, [...args], {
          cwd: at,
          env: { ...own },
          cols,
          rows,
          encoding: null,
        });
        const chunks: Buffer[] = [];
        let over = false;
        let wake: () => void = () => undefined;
        // Without an encoding the library gives bytes, which its types do not say.
        pty.onData((data) => {
          chunks.push(Buffer.from(data));
          wake();
        });
        const exited = new Promise<{ exitCode: number | null }>((resolve) =>
          pty.onExit(({ exitCode }) => {
            over = true;
            wake();
            resolve({ exitCode });
          }),
        );
        return Promise.resolve({
          exited,
          output: (async function* () {
            for (;;) {
              const chunk = chunks.shift();
              if (chunk) yield chunk;
              else if (over) return;
              else await new Promise<void>((resolve) => (wake = resolve));
            }
          })(),
          write: (data: Uint8Array) => pty.write(Buffer.from(data)),
          resize: (width: number, height: number) => pty.resize(width, height),
          kill: () => pty.kill(),
        });
      },
    },
  };
}
interface Size {
  cols: number;
  rows: number;
}

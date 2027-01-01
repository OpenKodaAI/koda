import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import type { DeskChild, StartChild } from '../../src/core/host-side/computer/child';

/** Programs of a host that answer what a test wants. */

export interface Started {
  command: string;
  args: readonly string[];
  stdin: PassThrough;
  stdout: PassThrough;
  stopped: boolean;
}
type Answer = { code: number; words?: string } | 'serves' | 'hangs' | 'is missing';

export function fakeChildren(answer: (command: string, args: readonly string[]) => Answer) {
  const started: Started[] = [];
  const spawn = vi.fn<StartChild>((command, args) => {
    const how = answer(command, args);
    if (how === 'is missing') return Promise.reject(new Error('ENOENT'));
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const one: Started = { command, args, stdin, stdout, stopped: false };
    started.push(one);
    let end = (_: number | null): void => undefined;
    const exited = new Promise<{ exitCode: number | null }>((resolve) => {
      end = (exitCode) => {
        stdout.end();
        resolve({ exitCode });
      };
    });
    if (typeof how === 'object') {
      // The words come after the end, as they can.
      setImmediate(() => {
        stdout.write(how.words ?? '');
        end(how.code);
      });
    }
    const child: DeskChild = {
      ...{ stdin, stdout, stderr, exited },
      stop: () => {
        one.stopped = true;
        end(null);
        return Promise.resolve();
      },
    };
    return Promise.resolve(child);
  });
  return { spawn, started, lines: () => started.map(({ args }) => args.join(' ')) };
}

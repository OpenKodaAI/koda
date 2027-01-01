import { type PassThrough, Readable, Writable } from 'node:stream';
import type { SpawnedProcess } from '../../processes';
import type { ProcessHandle } from '../../workspace';

/** A program with pipes on a host, with the streams of a local process. */
export function streamsOf(
  proc: ProcessHandle,
  processId: string,
  /** What takes the words of the program for its user. It is there before the program is. */
  stderr: PassThrough | null = null,
): SpawnedProcess {
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, done) {
      proc.write(chunk);
      done();
    },
    final(done) {
      proc.endInput();
      done();
    },
  });
  // The program can be gone before its input is written.
  stdin.on('error', () => undefined);
  const stdout = Readable.from(proc.output, { objectMode: false });
  const end = () => stderr?.end();
  void proc.exited.then(end, end);
  return {
    processId,
    pid: proc.pid,
    kill: (signal) => proc.kill(signal),
    exited: proc.exited,
    stdin,
    stdout,
    stderr,
    async stop() {
      proc.kill('SIGKILL');
      await proc.exited;
      return { escalated: true };
    },
  };
}

import type { Readable, Writable } from 'node:stream';
import * as z from 'zod';
import { KodaError, type CancelTimer, type Clock } from '../../kernel';
import type { ProcessHandle } from '../ports';

/** One exec channel from the approved host launcher. No launch or signal authority. */
export interface RuntimeChannel {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly exited: ProcessHandle['exited'];
}

type Supervised = ProcessHandle & { readonly procStartTime: number };
const HEARTBEAT_MS = 5000;
const MAX_IDENTITY = 32;
const DATA_BYTES = 3072;
const MAX_QUEUED = 16 * 1024 * 1024;
const identity = z
  .string()
  .regex(/^[1-9]\d* (0|[1-9]\d*)$/)
  .transform((s) => s.split(' ').map(Number))
  .pipe(z.tuple([z.int().min(2).max(2147483647), z.int().nonnegative()]));
const binary = z.instanceof(Uint8Array);

const invalid = () => new KodaError('runtime.protocol_error');
const status = z
  .strictObject({
    /** Windows has 32 bits for it. */
    exitCode: z.int().min(0).max(0xffffffff).nullable(),
    signal: z
      .string()
      .regex(/^SIG[A-Z0-9]{1,16}$/)
      .nullable(),
  })
  .refine((s) => (s.exitCode === null) !== (s.signal === null));

function discardOutput(channel: RuntimeChannel) {
  channel.stdout.destroy();
  channel.stderr.destroy();
}

/** A failed link may never supply the host exit status. */
function observeExit(channel: RuntimeChannel, finish: () => void) {
  let fail!: () => void;
  const exited = new Promise<Awaited<ProcessHandle['exited']>>((resolve, reject) => {
    fail = () => {
      finish();
      reject(invalid());
    };
    for (const stream of [channel.stdin, channel.stdout, channel.stderr]) stream.on('error', fail);
    void channel.exited.then((value) => {
      const result = status.safeParse(value);
      if (result.success) resolve(result.data);
      else fail();
    }, fail);
  })
    .catch(() => {
      // An adapter can be awaiting output even after its status observer has failed.
      discardOutput(channel);
      throw invalid();
    })
    .finally(finish);
  // The process may exit before the caller receives a handle to observe.
  void exited.catch(() => {});
  return { exited, fail };
}

async function* bytes(stream: Readable): AsyncIterable<Uint8Array> {
  try {
    for await (const chunk of stream) yield binary.parse(chunk);
  } catch {
    throw invalid();
  }
}

/** R3670. Only the first bounded diagnostic line carries accounting metadata. */
function readIdentity(stderr: Readable, ready: (id: [number, number]) => void, fail: () => void) {
  let line = '';
  function read(chunk: unknown) {
    if (!(chunk instanceof Uint8Array)) return fail();
    const lf = chunk.indexOf(10);
    const length = lf < 0 ? chunk.length : lf;
    if (line.length + length > MAX_IDENTITY) return fail();
    line += Buffer.from(chunk.subarray(0, length)).toString('latin1');
    if (lf < 0) return;
    const parsed = identity.safeParse(line);
    if (!parsed.success) return fail();
    drain();
    ready(parsed.data);
  }
  function drain() {
    stderr.removeListener('data', read);
    stderr.removeListener('end', fail);
    stderr.resume();
  }
  stderr.once('end', fail);
  stderr.on('data', read);
  return drain;
}

export function superviseRuntime(channel: RuntimeChannel, clock: Clock, signal: AbortSignal) {
  const { stdin, stdout, stderr } = channel;
  return new Promise<Supervised>((resolve, reject) => {
    let active = false;
    let ended = false;
    let closing = false;
    let terminated = false;
    let cancel: CancelTimer = clock.setTimer(HEARTBEAT_MS, () => {
      if (active) heartbeat();
      else finish(new KodaError('runtime.start_timeout'));
    });
    let drain = () => {};

    function finish(error?: KodaError) {
      if (ended) return;
      ended = true;
      cancel();
      signal.removeEventListener('abort', abort);
      drain();
      if (!active) {
        discardOutput(channel);
        reject(error ?? invalid());
      }
      stdin.destroy();
    }

    function send(frame: string) {
      // A channel that takes no more has closed, and how the program ended is on its way.
      if (ended || !stdin.writable) return false;
      if (stdin.writableLength + frame.length > MAX_QUEUED) {
        fail();
        return false;
      }
      try {
        stdin.write(frame);
        return !ended;
      } catch {
        fail();
        return false;
      }
    }

    function heartbeat() {
      if (send('H0000\n')) cancel = clock.setTimer(HEARTBEAT_MS, heartbeat);
    }

    function write(data: Uint8Array) {
      if (closing || ended) throw invalid();
      for (let i = 0; i < data.length; i += DATA_BYTES) {
        const payload = Buffer.from(data.subarray(i, i + DATA_BYTES)).toString('base64');
        if (!send('D' + String(payload.length).padStart(4, '0') + ':' + payload + '\n'))
          throw invalid();
      }
    }

    function endInput() {
      if (closing || ended) return;
      closing = true;
      send('C0000\n');
    }

    function kill(sig: 'SIGTERM' | 'SIGKILL' = 'SIGKILL') {
      if (ended) return;
      if (sig === 'SIGTERM') {
        if (!terminated) send('T0000\n');
        terminated = true;
        return;
      }
      if (send('K0000\n')) {
        cancel();
        ended = true;
        signal.removeEventListener('abort', abort);
        stdin.end();
      }
    }

    function abort() {
      if (active) kill();
      else finish(new KodaError('runtime.killed'));
    }

    const { exited, fail } = observeExit(channel, finish);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    drain = readIdentity(
      stderr,
      ([pid, procStartTime]) => {
        if (ended) return;
        active = true;
        resolve({
          pid,
          pgid: pid,
          procStartTime,
          output: bytes(stdout),
          write,
          endInput,
          kill,
          exited,
        });
      },
      fail,
    );
  });
}

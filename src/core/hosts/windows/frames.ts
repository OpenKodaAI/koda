import { Transform, Writable } from 'node:stream';
import type { CancelTimer, Clock } from '../../kernel';
import type { HostChannel } from '../ports';

/** The frames of L24b §5.6 on the input of a supervisor, and the line that names its program. */

const DATA_BYTES = 3_072;
const HEARTBEAT_MS = 3_000;

export const HEART = 'H0000\n';
export const CLOSE = 'C0000\n';

export function framed(data: Uint8Array): string {
  const frames: string[] = [];
  for (let at = 0; at < data.length; at += DATA_BYTES) {
    const text = Buffer.from(data.subarray(at, at + DATA_BYTES)).toString('base64');
    frames.push(`D${String(text.length).padStart(4, '0')}:${text}\n`);
  }
  return frames.join('');
}

/** Everything after the first line. */
export function afterFirstLine(): Transform {
  let after = false;
  return new Transform({
    transform(chunk: Buffer, _, done) {
      const at = after ? 0 : chunk.indexOf(10) + 1;
      if (!after && at === 0) return done();
      after = true;
      done(null, at < chunk.length ? chunk.subarray(at) : undefined);
    },
  });
}

/**
 * A command of Koda itself behind a supervisor with frames. It has read its input when it begins.
 * The end of the channel's input ends it, and so does a desktop that is silent.
 */
export function plainChannel(
  channel: HostChannel,
  clock: Clock,
  input: Uint8Array | undefined,
): HostChannel {
  const { stdin } = channel;
  let cancel: CancelTimer = () => undefined;
  const beat = () => {
    if (!stdin.writable) return;
    stdin.write(HEART);
    cancel = clock.setTimer(HEARTBEAT_MS, beat);
  };
  if (input?.length) stdin.write(framed(input));
  stdin.write(CLOSE);
  beat();
  const over = () => cancel();
  channel.exited.then(over, over);
  const stderr = afterFirstLine();
  channel.stderr.pipe(stderr);
  return {
    ...channel,
    stdin: new Writable({
      write: (_chunk, _encoding, done) => done(),
      final(done) {
        cancel();
        stdin.end();
        done();
      },
    }),
    stderr,
    close() {
      cancel();
      channel.close();
    },
  };
}

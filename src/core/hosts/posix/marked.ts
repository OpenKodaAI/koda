import { Transform, type Readable, type TransformCallback } from 'node:stream';

/**
 * What a script says between the output of its command. Each such line starts with a random word,
 * so nothing that a login file or the command prints passes for one.
 */

const NEWLINE = 10;
/** A login file may print a page. Endless output before the script starts is a broken host. */
const MAX_NOISE = 1024 * 1024;

export type Say = (words: string) => void;

/**
 * The bytes after the first line with the mark, and no line with the mark: its text goes to `say`.
 * A carriage return before the end of a line is the terminal's.
 */
export function marked(source: Readable, mark: string, say: Say): Transform {
  const word = Buffer.from(mark);
  let held: Buffer = Buffer.alloc(0);
  let open = false;
  let noise = 0;

  /** What cannot belong to a mark any more. */
  function* free(): Generator<Buffer> {
    for (;;) {
      const at = held.indexOf(word);
      if (at === -1) {
        const keep = beginning(held, word);
        yield held.subarray(0, held.length - keep);
        held = held.subarray(held.length - keep);
        return;
      }
      yield held.subarray(0, at);
      const end = held.indexOf(NEWLINE, at);
      held = held.subarray(at);
      if (end === -1) return;
      const words = held
        .subarray(word.length, end - at)
        .toString('utf8')
        .trim();
      held = held.subarray(end - at + 1);
      open = true;
      say(words);
    }
  }
  const out = new Transform({
    transform(chunk: Buffer, _encoding, done: TransformCallback) {
      held = held.length === 0 ? chunk : Buffer.concat([held, chunk]);
      for (const part of free()) {
        if (open) {
          if (part.length > 0) out.push(part);
        } else if ((noise += part.length) > MAX_NOISE) {
          source.unpipe(out);
          source.resume();
          return out.end();
        }
      }
      done();
    },
    flush(done) {
      // It began like a mark and was none.
      if (open && held.length > 0) out.push(held);
      done();
    },
  });
  out.on('error', () => undefined);
  source.pipe(out);
  return out;
}

function beginning(held: Buffer, word: Buffer): number {
  for (let size = Math.min(held.length, word.length - 1); size > 0; size -= 1)
    if (held.subarray(held.length - size).equals(word.subarray(0, size))) return size;
  return 0;
}

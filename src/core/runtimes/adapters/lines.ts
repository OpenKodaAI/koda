import { KodaError } from '../../kernel';

/**
 * A longer line ends the process, and with it the turn. One line can hold the whole thread that
 * Codex resumes, or the pictures that a tool answered with (R5854).
 */
export const MAX_FRAME = 64 * 1024 * 1024;

export async function* lines(output: AsyncIterable<Uint8Array>, max = MAX_FRAME) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = Buffer.alloc(1024),
    used = 0;
  for await (const chunk of output) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      const size = used + end - offset;
      if (size > max) throw new KodaError('runtime.protocol_error');
      if (size > buffer.length) {
        const next = Buffer.alloc(Math.min(max, Math.max(size, buffer.length * 2)));
        buffer.copy(next, 0, 0, used);
        buffer = next;
      }
      buffer.set(chunk.subarray(offset, end), used);
      used = size;
      offset = end + 1;
      if (newline >= 0) {
        if (used) yield decoder.decode(buffer.subarray(0, used));
        used = 0;
      }
    }
  }
  if (used) yield decoder.decode(buffer.subarray(0, used));
}

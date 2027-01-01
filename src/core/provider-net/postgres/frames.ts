import type { Duplex } from 'node:stream';
import { KodaError } from '../../kernel';

const errorResponse = 'E'.charCodeAt(0);
// A cursor bounds row count but pg must buffer a complete DataRow before decoding it.
// Reject an oversized frame at its header on the post-authentication plaintext stream.
// The same pass keeps the start of the last ErrorResponse: pg exposes only its translated severity.
export function watchFrames(stream: Duplex) {
  const header = Buffer.alloc(5);
  let filled = 0;
  let remaining = 0;
  let report: Buffer | undefined;
  stream.prependListener('data', (chunk: Buffer) => {
    let offset = 0;
    while (offset < chunk.length) {
      if (remaining) {
        const skip = Math.min(remaining, chunk.length - offset);
        if (header[0] === errorResponse && report && report.length < 1024)
          report = Buffer.concat([report, chunk.subarray(offset, offset + Math.min(skip, 1024))]);
        offset += skip;
        remaining -= skip;
        continue;
      }
      const copied = chunk.copy(header, filled, offset, offset + header.length - filled);
      filled += copied;
      offset += copied;
      if (filled !== header.length) return;
      filled = 0;
      const size = header.readUInt32BE(1);
      if (size < 4 || size > 8 * 1024 * 1024) {
        stream.destroy(new KodaError('net.too_large'));
        return;
      }
      remaining = size - 4;
      if (header[0] === errorResponse) report = Buffer.alloc(0);
    }
  });
  /** The severity that `lc_messages` never translates (field `V`, PostgreSQL 9.6 and later). */
  return () => {
    const fields = report?.toString('latin1').split('\0') ?? [];
    return fields.find((field) => field.startsWith('V'))?.slice(1);
  };
}

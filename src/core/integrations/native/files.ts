import * as z from 'zod';
import { fileLimit, type Client } from './request';
import { unavailable, invalid } from './auth';
import { KodaError } from '../../kernel';
export const fileResult = z.union([
  z.object({ text: z.string() }),
  z.object({ blobId: z.string().min(1) }),
]);
export async function deliver(
  c: Client,
  bytes: Uint8Array,
  name: string,
  mime: string,
  attachment = false,
) {
  if (bytes.length > fileLimit) throw new KodaError('net.too_large');
  c.clean({ bytes, name, mime });
  if (!attachment && mime.startsWith('text/')) {
    try {
      return { text: new TextDecoder('utf8', { fatal: true }).decode(bytes) };
    } catch {
      return invalid();
    }
  }
  if (!c.storeBlob) return unavailable();
  c.signal.throwIfAborted();
  return { blobId: await c.storeBlob({ bytes, name, mime, signal: c.signal }) };
}

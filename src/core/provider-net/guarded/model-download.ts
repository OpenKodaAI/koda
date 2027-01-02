import { KodaError, isKodaError } from '../../kernel';
import { blocked } from './address';
import { CONSUMERS } from './consumers';
import type { GuardedFetch } from './guarded-fetch';

export function checkModelHost(url: URL, hops: number): void {
  if (url.hostname === 'huggingface.co' || url.hostname === 'raw.githubusercontent.com') return;
  // The signed CDN location is only valid as a redirect, never as an initial request.
  if (hops > 0 && url.hostname === 'us.aws.cdn.hf.co') return;
  throw blocked('unapproved model host');
}

/** Only the memory module supplies the pinned URLs after consent. It verifies SHA-256 before use. */
export function modelDownloader(guard: GuardedFetch) {
  return async (url: string, bytes: number, signal: AbortSignal): Promise<Uint8Array> => {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > CONSUMERS['model-download'].maxBytes)
      throw new KodaError('embedding.integrity');
    try {
      const response = await guard.fetch('model-download', url, { maxBytes: bytes, signal });
      if (response.status !== 200) throw new KodaError('embedding.download_failed');
      if (response.body.byteLength !== bytes) throw new KodaError('embedding.integrity');
      return response.body;
    } catch (error) {
      if (signal.aborted) throw new DOMException('Operation aborted', 'AbortError');
      if (isKodaError(error) && ['net.too_large', 'embedding.integrity'].includes(error.code))
        throw new KodaError('embedding.integrity');
      // Redirect URLs can contain temporary signatures. Never propagate underlying diagnostics.
      throw new KodaError('embedding.download_failed');
    }
  };
}

/**
 * The same for a part of a file that is too large for one answer: a broken download goes on where
 * it stopped. The caller verifies the whole file.
 */
export function modelPart(guard: GuardedFetch) {
  return async (url: string, range: { from: number; to: number }, signal: AbortSignal) => {
    const { from, to } = range;
    const bytes = to - from;
    try {
      const { status, headers, body } = await guard.fetch('model-download', url, {
        maxBytes: bytes,
        range,
        signal,
      });
      // A host may answer a part that is the whole file with the file.
      const whole = status === 200 && from === 0;
      const part =
        status === 206 && headers.get('content-range')?.startsWith(`bytes ${from}-${to - 1}/`);
      if ((!whole && !part) || body.byteLength !== bytes)
        throw new KodaError('embedding.download_failed');
      return body;
    } catch {
      if (signal.aborted) throw new DOMException('Operation aborted', 'AbortError');
      // Redirect URLs can contain temporary signatures. Never propagate underlying diagnostics.
      throw new KodaError('embedding.download_failed');
    }
  };
}

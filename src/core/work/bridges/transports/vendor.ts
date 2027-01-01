import { KodaError, type Clock } from '../../../kernel';
import type { OutgoingFile, VendorAnswer } from '../ports';

/** What the three transports share: waits, refusals and the bytes of a file. */

const LONGEST = 60_000;

/** Ends early, without an error, once the signal is given. */
export function pause(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = clock.setTimer(ms, done);
    function done() {
      stop();
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** 1 s, 2 s, 4 s … up to a minute, with up to a quarter more so that clients do not go together. */
export const backoff = (tries: number, random: () => number) =>
  Math.round(Math.min(LONGEST, 1_000 * 2 ** Math.min(tries, 6)) * (1 + random() / 4));

export const slowed = (seconds: number | null | undefined) =>
  new KodaError('rpc.rate_limited', {
    params: { seconds: Math.min(3_600, Math.max(1, Math.ceil(seconds ?? 5))) },
  });

/** The refusals that mean the same for every vendor. A 5xx says nothing about the message. */
export function refuse({ status, retryAfter }: VendorAnswer, seconds?: number | null): never {
  if (status === 401) throw new KodaError('integrations.account_expired');
  if (status === 429) throw slowed(seconds ?? retryAfter);
  if (status >= 500) throw new KodaError('run.outcome_unknown');
  if (status === 403) throw new KodaError('integrations.scope_missing');
  throw new KodaError('rpc.invalid_input');
}

/** The size was checked against the vendor's limit. The bytes are counted all the same. */
export async function blobOf({ stream, size, mime }: OutgoingFile): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let read = 0;
  for await (const chunk of stream as AsyncIterable<Uint8Array>) {
    read += chunk.byteLength;
    if (read > size) throw new KodaError('net.too_large');
    chunks.push(Uint8Array.from(chunk));
  }
  return new Blob(chunks, { type: mime });
}

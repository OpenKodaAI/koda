/** One answer. The body ends by itself, or when `signal` says so. */
export interface Answer {
  status: number;
  /** The address of a redirect. Whoever opened it does not follow it. */
  location?: string | undefined;
  body: AsyncIterable<Uint8Array>;
}
/** One GET over the proxy of the system, without cookies, cache or a name of this computer. */
export type Open = (url: string, signal: AbortSignal) => Promise<Answer>;

export class TooLarge extends Error {}
export class HttpStatus extends Error {
  constructor(readonly status: number) {
    super(`status ${status}`);
  }
}

const REDIRECTS_MAX = 5;

/** `https:` only, at every step. A release of GitHub answers with one redirect to its storage. */
export async function openSecurely(open: Open, url: string, signal: AbortSignal): Promise<Answer> {
  let at = new URL(url);
  for (let i = 0; i <= REDIRECTS_MAX; i += 1) {
    if (at.protocol !== 'https:') throw new Error('not https');
    signal.throwIfAborted();
    const answer = await open(at.href, signal);
    if (answer.status < 300 || answer.status > 399 || !answer.location) return answer;
    at = new URL(answer.location, at);
  }
  throw new Error('too many redirects');
}

/** Hands the body out in pieces, and stops at the byte after `max`. */
export async function* limited(
  body: AsyncIterable<Uint8Array>,
  max: number,
): AsyncGenerator<Uint8Array> {
  let bytes = 0;
  for await (const piece of body) {
    bytes += piece.byteLength;
    if (bytes > max) throw new TooLarge('larger than it may be');
    yield piece;
  }
}

/** A small file, whole. Throws `HttpStatus`, `TooLarge`, or what the network said. */
export async function fetchSmall(
  open: Open,
  url: string,
  max: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const answer = await openSecurely(open, url, signal);
  if (answer.status !== 200) throw new HttpStatus(answer.status);
  const pieces: Uint8Array[] = [];
  for await (const piece of limited(answer.body, max)) pieces.push(piece);
  return Buffer.concat(pieces);
}

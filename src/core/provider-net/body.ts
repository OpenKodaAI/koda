import type { IncomingMessage } from 'node:http';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import { KodaError, type Clock, type CancelTimer } from '../kernel';

/**
 * Turns a Node response into a WHATWG `Response` body with the funnel's limits: decompression
 * (`gzip`, `deflate`, `br`), a cap on decoded bytes (a compression bomb is cut at the cap), an idle
 * timer between chunks and an optional deadline for the whole body (L04 §5.10, §7).
 */

export interface BodyLimits {
  maxBytes: number;
  idleMs: number;
  /** Absolute deadline (clock ms) for the whole exchange; `undefined` = none. */
  deadline: number | undefined;
  /** The caller's abort: it fails the body read with an `AbortError` and closes the socket. */
  signal?: AbortSignal | undefined;
  /** Over `maxBytes`, end the body at the cap instead of failing it (error bodies, L04 §6). */
  truncate?: boolean;
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function decoded(res: IncomingMessage): { stream: Readable; decoded: boolean } {
  const encoding = String(res.headers['content-encoding'] ?? '')
    .trim()
    .toLowerCase();
  if (encoding === 'gzip' || encoding === 'x-gzip')
    return { stream: res.pipe(createGunzip()), decoded: true };
  if (encoding === 'deflate') return { stream: res.pipe(createInflate()), decoded: true };
  if (encoding === 'br') return { stream: res.pipe(createBrotliDecompress()), decoded: true };
  return { stream: res, decoded: false };
}

export function responseHeaders(res: IncomingMessage, wasDecoded: boolean): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    if (wasDecoded && (name === 'content-encoding' || name === 'content-length')) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  return headers;
}

/** Builds the `Response`; `onDone` runs once when the body ends, fails or is cancelled. */
export function toResponse(
  res: IncomingMessage,
  limits: BodyLimits,
  clock: Clock,
  onDone: () => void,
): Response {
  const status = res.statusCode ?? 0;
  const init = { status, statusText: res.statusMessage ?? '' };
  if (NULL_BODY.has(status) || status < 200) {
    res.resume();
    onDone();
    return new Response(null, {
      ...init,
      status: status < 200 ? 502 : status,
      headers: responseHeaders(res, false),
    });
  }
  const { stream, decoded: wasDecoded } = decoded(res);
  let bytes = 0;
  let idle: CancelTimer | undefined;
  let deadline: CancelTimer | undefined;
  let finished = false;
  let onAbort: (() => void) | undefined;
  const release = () => {
    idle?.();
    deadline?.();
    if (onAbort) limits.signal?.removeEventListener('abort', onAbort);
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        release();
        if (error) {
          res.destroy();
          stream.destroy();
          controller.error(error);
        } else controller.close();
        onDone();
      };
      const armIdle = () => {
        idle?.();
        idle = clock.setTimer(limits.idleMs, () =>
          finish(new KodaError('provider.timeout', { detail: 'idle between chunks' })),
        );
      };
      if (limits.deadline !== undefined) {
        deadline = clock.setTimer(Math.max(0, limits.deadline - clock.now()), () =>
          finish(new KodaError('provider.timeout', { detail: 'deadline' })),
        );
      }
      armIdle();
      if (limits.signal?.aborted) {
        finish(abortError());
        return;
      }
      onAbort = () => finish(abortError());
      limits.signal?.addEventListener('abort', onAbort, { once: true });
      stream.on('data', (chunk: Buffer) => {
        if (finished) return;
        bytes += chunk.byteLength;
        if (bytes > limits.maxBytes && limits.truncate === true) {
          const keep = chunk.byteLength - (bytes - limits.maxBytes);
          if (keep > 0) controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, keep));
          res.destroy();
          stream.destroy();
          finish();
          return;
        }
        if (bytes > limits.maxBytes) {
          finish(new KodaError('provider.bad_response', { detail: 'body over the size cap' }));
          return;
        }
        armIdle();
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if ((controller.desiredSize ?? 1) <= 0) stream.pause();
      });
      stream.once('end', () => finish());
      stream.once('error', () =>
        finish(new KodaError('provider.bad_response', { detail: 'body stream failed' })),
      );
      res.once('aborted', () =>
        finish(new KodaError('provider.unreachable', { detail: 'connection reset' })),
      );
    },
    pull() {
      stream.resume();
    },
    cancel() {
      if (finished) return;
      finished = true;
      release();
      res.destroy();
      stream.destroy();
      onDone();
    },
  });
  return new Response(body, { ...init, headers: responseHeaders(res, wasDecoded) });
}

/** Reads a whole body as text; the cap was applied while streaming. */
export async function readText(response: Response): Promise<string> {
  return response.text();
}

/** Reads a body as JSON; an unparsable body is `provider.bad_response`. */
export async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new KodaError('provider.bad_response', { detail: 'body is not JSON' });
  }
}

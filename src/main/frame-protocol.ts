import type { MainCallResult } from '@koda/contracts/host-bridge';
import { FRAME_BOOTSTRAP, ARTIFACT_CSP, frameCsp } from '@koda/contracts/security/frame-csp';

type Frame = NonNullable<MainCallResult<'frames.resolve'>>;
type Chunk = MainCallResult<'artifacts.resolveFrame'>;
export type FrameUrl =
  { kind: 'frame'; id: string } | { kind: 'artifact'; id: string; path: string };
const bootstrap = Buffer.from('<script>' + FRAME_BOOTSTRAP + '</script>');
const FRAME = /^koda-frame:\/\/([0-9a-f]{32})\/$/;
const PAGE = /^koda-artifact:\/\/([0-9a-f]{32})\/([^?#]+)(?:\?[^#]*)?$/;

export function parseFrameUrl(raw: string): FrameUrl | null {
  if (raw.length > 16_384 || /\p{Cc}/u.test(raw)) return null;
  const id = FRAME.exec(raw)?.[1];
  if (id) return { kind: 'frame', id };
  const match = PAGE.exec(raw);
  if (!match?.[1] || !match[2]) return null;
  try {
    const parts = match[2].split('/').map((part) => decodeURIComponent(part));
    if (parts.some((part) => !part || part.startsWith('.') || /[\p{Cc}:\\/]/u.test(part)))
      return null;
    const path = parts.join('/');
    return path.length <= 4096 ? { kind: 'artifact', id: match[1], path } : null;
  } catch {
    return null;
  }
}
export const unavailable = () =>
  new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

function headers(mime: string, csp: string) {
  return {
    'Content-Type': mime === 'text/html' ? 'text/html; charset=utf-8' : mime,
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-DNS-Prefetch-Control': 'off',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}
export function frameResponse(frame: Frame) {
  if (!frame.kind) return unavailable();
  const body = Buffer.concat([bootstrap, Buffer.from(frame.data, 'base64')]);
  const csp = frame.kind === 'artifact' ? ARTIFACT_CSP : frameCsp(frame.connectDomains);
  return new Response(body, { headers: headers('text/html', csp) });
}

type ReadPage = (offset: number) => Promise<Chunk>;
export async function pageResponse(read: ReadPage) {
  const first = await read(0);
  if (!first) return unavailable();
  const { size, mime } = first;
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (mime === 'text/html') controller.enqueue(bootstrap);
    },
    async pull(controller) {
      const chunk = offset === 0 ? first : await read(offset);
      if (!chunk || chunk.mime !== mime || chunk.size !== size)
        throw new TypeError('Frame expired');
      const data = Buffer.from(chunk.data, 'base64');
      if (offset + data.length > size || (!data.length && size))
        throw new TypeError('Invalid frame length');
      if (data.length) controller.enqueue(data);
      offset += data.length;
      if (offset === size) controller.close();
    },
  });
  return new Response(body, { headers: headers(mime, ARTIFACT_CSP) });
}

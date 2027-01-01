import type { IncomingMessage } from 'node:http';
import { INGRESS_PATH } from './protocol';

/** What a request asks for (L24 §5.8, §5.8.1). A refusal is a number and no word more. */

export type Route =
  | { refuse: 400 | 403 | 404 | 405; allow?: string }
  | { file: string }
  | { webhook: { roomId: string; path: string } }
  | { core: true }
  | { device: string };
type Asked = Pick<IncomingMessage, 'method' | 'url' | 'headers' | 'rawHeaders'>;

const IN_ROOM = /^\/r\/([A-Za-z0-9_-]{43})(\/.*)$/;
const WEBHOOK = /^\/w\/([A-Za-z0-9_-]{43})\/(.+)$/;

function once(request: Asked, name: string): string | undefined {
  const values = request.rawHeaders.filter(
    (_, at, all) => at % 2 === 1 && all[at - 1]?.toLowerCase() === name,
  );
  return values.length === 1 ? values[0] : undefined;
}

export function routeOf(
  request: Asked,
  upgrade: boolean,
  isRoom: (roomId: string) => boolean,
): Route {
  const target = request.url ?? '';
  if (!upgrade && target.startsWith('/w/')) {
    if (request.method !== 'POST') return { refuse: 405, allow: 'POST' };
    const [, roomId = '', path = ''] = WEBHOOK.exec(target) ?? [];
    return INGRESS_PATH.test(path) && isRoom(roomId)
      ? { webhook: { roomId, path } }
      : { refuse: 404 };
  }
  if (request.method !== 'GET' && (upgrade || request.method !== 'HEAD'))
    return { refuse: 405, allow: 'GET, HEAD' };
  const host = once(request, 'host')?.toLowerCase();
  if (host === undefined) return { refuse: 400 };
  if (upgrade && request.headers.upgrade?.toLowerCase() !== 'websocket') return { refuse: 400 };
  if (upgrade && target === '/v1/core') return { core: true };

  const [, roomId = '', inside = ''] = IN_ROOM.exec(target.split(/[?#]/, 1)[0] ?? '') ?? [];
  if (inside === '') return { refuse: 404 };
  if (!isRoom(roomId)) return { refuse: 403 };
  if (!upgrade) return inside === '/rpc' ? { refuse: 404 } : { file: inside };
  if (target !== `/r/${roomId}/rpc`) return { refuse: 404 };
  // Only the shell of this relay may use a browser to come here.
  return once(request, 'origin') === `https://${host}` ? { device: roomId } : { refuse: 403 };
}

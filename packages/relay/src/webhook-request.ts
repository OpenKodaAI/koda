import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Reply } from './delivery';
import { answerHeaders } from './headers';
import type { Log } from './log';
import type { Rooms } from './rooms';
import { webhookHeaders } from './webhook-headers';

/** One webhook of a vendor as an HTTP request (L24 §5.8.1). */
export function takeWebhook(
  { rooms, log }: { rooms: Rooms; log: Log },
  { roomId, path }: { roomId: string; path: string },
  request: IncomingMessage,
  response: ServerResponse,
): void {
  function reply({ status, retryAfter }: Reply): void {
    if (response.headersSent) return;
    log.webhook(status);
    response.writeHead(status, {
      ...answerHeaders(),
      'Content-Length': 0,
      ...(retryAfter === undefined ? {} : { 'Retry-After': retryAfter }),
      // A vendor that is still sending would lose the answer with its connection. So the rest is
      // read and thrown away, until the time of the connection is over.
      ...(request.complete ? {} : { Connection: 'keep-alive' }),
    });
    response.end();
    if (request.complete) return;
    request.once('end', () => request.socket.end());
    request.resume();
  }

  const length = Number(request.headers['content-length'] ?? 0);
  const delivery = rooms.deliver(
    roomId,
    { path, headers: webhookHeaders(request.headers), length },
    { reply, more: () => void request.resume() },
  );
  if (!delivery) {
    log.webhook(0);
    request.socket.destroy();
    return;
  }
  if ('status' in delivery) return reply(delivery);
  request.on('data', (bytes: Buffer) => {
    if (!response.headersSent && !delivery.push(bytes)) request.pause();
  });
  request.once('end', () => delivery.end());
  response.once('close', () => delivery.gone());
}

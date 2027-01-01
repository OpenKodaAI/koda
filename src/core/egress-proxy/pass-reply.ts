import type { ClientRequest, ServerResponse } from 'node:http';
import { keptHeaders } from './http-head';

/** What HTTP/1.1 shows after the number. Every client ignores it (RFC 9112 §4). */
const REASON = /^[\x20-\x7e]+$/;

/**
 * Passes on what a site answers (R5746). Every byte of it is the site's: Node reads a number like
 * `099` and a reason with a control character, and refuses to write either. This runs in a listener,
 * where a throw would end the Core. What cannot be passed on is no answer, and neither is a connection
 * that ends without one (`101`, which nobody asked for).
 */
export function passReply(upstream: ClientRequest, answer: ServerResponse, none: () => void): void {
  const failed = () => {
    if (answer.headersSent) answer.destroy();
    else if (!answer.destroyed) none();
  };
  upstream.on('response', (reply) => {
    reply.on('error', () => answer.destroy());
    const { statusCode = 0, statusMessage = '' } = reply;
    if (statusCode < 200 || statusCode > 999) return failed();
    answer.sendDate = false;
    try {
      const headers = keptHeaders(reply);
      if (REASON.test(statusMessage)) answer.writeHead(statusCode, statusMessage, headers);
      else answer.writeHead(statusCode, headers);
    } catch {
      return failed();
    }
    reply.pipe(answer);
  });
  upstream.on('error', failed);
  upstream.on('close', () => {
    if (!answer.headersSent) failed();
  });
  answer.on('error', () => answer.destroy());
  answer.on('close', () => upstream.destroy());
}

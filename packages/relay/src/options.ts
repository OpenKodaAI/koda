import { parseArgs } from 'node:util';
import { RELAY_LIMITS, ROOM_ID } from './protocol';
import { isLoopback } from './source';

/** What the relay is started with (L24 §5.8). It has no file of settings and no environment. */

export const USAGE = `koda-relay: carries the encrypted connection between your phone and Koda at home

  koda-relay --room <id> --tls-cert <file> --tls-key <file> [--port 443] [--host <address>]
  koda-relay --room <id> --behind-proxy [--port 8443]

  --room <id>        A room to serve: Koda shows it in Settings > Remote access. Up to ${RELAY_LIMITS.rooms.toString()} times.
  --tls-cert <file>  The certificate and its chain (PEM), from a public authority.
  --tls-key <file>   Its private key (PEM).
  --behind-proxy     Without TLS, on 127.0.0.1 only. A reverse proxy in front has the certificate. It
                     has to pass on Host, Origin and X-Forwarded-For, and WebSockets.
  --port <number>    443 with a certificate and 8443 behind a proxy.
  --host <address>   Another address to listen on. All of them with a certificate.
  --help             This text.

  The relay keeps nothing on disk. Send it SIGHUP to read a renewed certificate.
`;

export interface StartOptions {
  rooms: string[];
  host: string;
  port: number;
  tls: { cert: string; key: string } | undefined;
}
export type Parsed = StartOptions | { help: true } | { wrong: string };

/** Undefined as a port: not a number between 1 and 65535. 0 is for tests, which ask for any. */
const portOf = (text: string) => {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : -1;
  return port >= 0 && port <= 65_535 ? port : undefined;
};

/** An id can begin with a dash, and Node takes that for the name of an option unless `=` joins them. */
const joined = (args: readonly string[]) =>
  args.flatMap((arg, at) => {
    const next = args[at + 1] ?? '';
    if (arg === '--room' && ROOM_ID.test(next)) return [`--room=${next}`];
    return args[at - 1] === '--room' && ROOM_ID.test(arg) ? [] : [arg];
  });

function read(args: readonly string[]) {
  try {
    return parseArgs({
      args: joined(args),
      options: {
        room: { type: 'string', multiple: true, default: [] },
        port: { type: 'string' },
        host: { type: 'string' },
        'tls-cert': { type: 'string' },
        'tls-key': { type: 'string' },
        'behind-proxy': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    }).values;
  } catch {
    // The message of Node repeats the argument, and a wrong one can be anything.
    return undefined;
  }
}

export function parseOptions(args: readonly string[]): Parsed {
  const values = read(args);
  if (!values) return { wrong: 'an option is not known or has no value' };
  if (values.help) return { help: true };

  const rooms = [...new Set(values.room)];
  if (rooms.length === 0) return { wrong: '--room is missing' };
  if (rooms.length > RELAY_LIMITS.rooms) return { wrong: 'too many rooms' };
  if (!rooms.every((room) => ROOM_ID.test(room))) return { wrong: 'a room has 43 characters' };

  const { 'tls-cert': cert, 'tls-key': key, 'behind-proxy': proxied } = values;
  if (proxied && (cert !== undefined || key !== undefined))
    return { wrong: '--behind-proxy and a certificate exclude each other' };
  if (!proxied && (cert === undefined || key === undefined))
    return { wrong: 'a certificate (--tls-cert and --tls-key) or --behind-proxy is necessary' };
  const host = values.host ?? (proxied ? '127.0.0.1' : '::');
  if (proxied && !isLoopback(host))
    return { wrong: 'without a certificate the relay listens on 127.0.0.1 only' };
  const port = portOf(values.port ?? (proxied ? '8443' : '443'));
  if (port === undefined) return { wrong: '--port is no port' };
  return {
    rooms,
    host,
    port,
    tls: cert !== undefined && key !== undefined ? { cert, key } : undefined,
  };
}

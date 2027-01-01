import * as z from 'zod';
import { KodaError, type CancelTimer } from '../../../kernel';
import type { TransportHost } from '../ports';

/** One connection to Discord's Gateway: hello, identify or resume, heartbeats and events. */

/** Guild messages, direct messages and the text of messages. */
const INTENTS = (1 << 9) | (1 << 12) | (1 << 15);
const MAX_BYTES = 4 * 1024 * 1024;
const START = 'wss://gateway.discord.gg';
const HOST = /^wss:\/\/gateway[a-z0-9-]*\.discord\.gg$/;
/** Neither 1000 nor 1001, which would end the session that is to be resumed. */
const RESUMABLE = 4_900;

const Payload = z.looseObject({
  op: z.number().int(),
  d: z.unknown(),
  s: z.number().int().nullish(),
  t: z.string().nullish(),
});
const Hello = z.looseObject({ heartbeat_interval: z.number().int().min(1_000).max(300_000) });
const Ready = z.looseObject({
  session_id: z.string().max(256),
  resume_gateway_url: z.string().max(512),
  user: z.looseObject({ id: z.string() }),
});

export interface Session {
  id: string;
  url: string;
  sequence: number;
}

export interface GatewayEvents {
  /** `fresh`: a new session, which repeats nothing of what was missed. */
  ready(fresh: boolean, botId: string | null): void;
  message(raw: unknown): void;
}

export interface GatewayEnd {
  /** The peer's code, or null when this side closed. */
  code: number | null;
  /** What the next connection resumes. Null: it starts a new session. */
  session: Session | null;
}

/** The address comes from Discord, so it is held against Discord's own names. */
function originOf(raw: string): string {
  const url = URL.parse(raw);
  const origin = url ? `wss://${url.host}` : '';
  if (url?.protocol !== 'wss:' || !HOST.test(origin)) throw new KodaError('net.ssrf_blocked');
  return origin;
}

/** Keeps the connection until one side ends it. */
export async function connectGateway(
  { api, sockets, clock, random }: TransportHost,
  before: Session | null,
  events: GatewayEvents,
  signal: AbortSignal,
): Promise<GatewayEnd> {
  let session = before && { ...before };
  const origin = originOf(session?.url ?? START);
  const socket = await sockets.open({
    url: `${origin}/?v=10&encoding=json`,
    origins: [origin],
    maxBytes: MAX_BYTES,
    signal,
  });
  let answered = true;
  let ours = false;
  let beat: CancelTimer | undefined;
  const send = (op: number, d: unknown) => socket.send(JSON.stringify({ op, d }));
  // The peer may take a while to answer the close, and nothing can be sent in that time.
  const leave = () => {
    ours = true;
    beat?.();
    socket.close(RESUMABLE);
  };
  /** The peer can close at any moment, and an error of a timer would end the Core (R5753). */
  function heartbeat(): void {
    if (ours) return;
    try {
      send(1, session?.sequence ?? null);
    } catch {
      leave();
    }
  }

  function keepAlive(interval: number, first: number): void {
    if (ours) return;
    beat = clock.setTimer(first, () => {
      // Nobody answered the last one: the connection is dead, whatever the socket says.
      if (!answered) return leave();
      answered = false;
      heartbeat();
      keepAlive(interval, interval);
    });
  }

  async function hello(data: unknown): Promise<void> {
    if (ours) return;
    const { heartbeat_interval: interval } = Hello.parse(data);
    keepAlive(interval, Math.floor(interval * random()));
    const token = await api.token(signal);
    // It may have been left while the token was read.
    if (ours) return;
    if (session) send(6, { token, session_id: session.id, seq: session.sequence });
    else
      send(2, {
        token,
        intents: INTENTS,
        properties: { os: process.platform, browser: 'koda', device: 'koda' },
      });
  }

  function dispatch(name: string | null | undefined, data: unknown): void {
    if (name === 'READY') {
      const ready = Ready.parse(data);
      session = {
        id: ready.session_id,
        url: originOf(ready.resume_gateway_url),
        sequence: session?.sequence ?? 0,
      };
      events.ready(true, ready.user.id);
    }
    if (name === 'RESUMED') events.ready(false, null);
    if (name === 'MESSAGE_CREATE') events.message(data);
  }

  try {
    for await (const text of socket.messages) {
      const { op, d, s, t } = Payload.parse(JSON.parse(text));
      if (op === 0) {
        dispatch(t, d);
        // Counted once it was stored, so a resume after a failure brings it again.
        if (session && typeof s === 'number') session.sequence = s;
      }
      if (op === 1) heartbeat();
      if (op === 7) leave();
      if (op === 9) {
        if (d !== true) session = null;
        leave();
      }
      if (op === 10) await hello(d);
      if (op === 11) answered = true;
    }
    const code = await socket.closed;
    return { code: ours ? null : code, session };
  } finally {
    beat?.();
    socket.close(RESUMABLE);
  }
}

import type { GuardedSocket, SocketRequest, SocketTransport } from '../../provider-net';
import type { Vendor } from './m7-events-fixture';

/** Telegram, Discord and WhatsApp as far as a bot sees them. Nothing here leaves the process. */

export interface Sent {
  path: string;
  json: Record<string, unknown>;
  /** The files of a form, as text. */
  files: { field: string; name: string; type: string; text: string }[];
}

/** What a request would write, with its files. */
async function read(request: Request, url: URL): Promise<Sent> {
  const path = url.pathname;
  if (!request.headers.get('content-type')?.startsWith('multipart/'))
    return { path, json: (await request.json()) as Record<string, unknown>, files: [] };
  const json: Record<string, unknown> = {};
  const files: Sent['files'] = [];
  for (const [field, value] of await request.formData())
    if (typeof value === 'string') json[field] = value;
    else files.push({ field, name: value.name, type: value.type, text: await value.text() });
  return { path, json, files };
}

const gone = () => new Response(null, { status: 404 });

/** One answer for each write that a test wants to go wrong, in order. */
function trouble() {
  const answers: (() => Response)[] = [];
  return {
    fail: (...next: (() => Response)[]) => void answers.push(...next),
    next: () => answers.shift(),
  };
}

export function telegramPeer(token: string) {
  const updates: { update_id: number; message: object }[] = [];
  const files = new Map<
    string,
    { path: string; bytes: Uint8Array<ArrayBuffer> | string; size?: number }
  >();
  const waiting = new Set<() => void>();
  const sent: Sent[] = [];
  const polls: string[] = [];
  const { fail, next } = trouble();
  let serial = 0;
  const peer = {
    vendor: 'telegram' as const,
    host: 'api.telegram.org',
    fields: { token },
    sent,
    polls,
    files,
    fail,
    /** Another program reads the same bot. */
    taken: false,
    revoked: false,
    /** The number of open long polls. */
    open: () => waiting.size,
    /** `chat`: a group. Without it the person writes to the bot. */
    write(from: string, text: string, { chat, ...extra }: { chat?: string } & object = {}): number {
      serial += 1;
      const chatPart = chat
        ? { id: Number(chat), type: 'supergroup' }
        : { id: Number(from), type: 'private' };
      updates.push({
        update_id: 100 + serial,
        message: {
          message_id: serial,
          date: Math.floor(peer.now() / 1_000),
          chat: chatPart,
          from: { id: Number(from), is_bot: false, first_name: `Person ${from}` },
          ...(text ? { text } : {}),
          ...extra,
        },
      });
      peer.wake();
      return serial;
    },
    wake() {
      for (const go of [...waiting]) go();
    },
    /** The vendor sends everything again that it was not told to forget. */
    now: () => 0,
    handle: (async (request, url) => {
      if (url.pathname.startsWith('/file/')) {
        const name = decodeURIComponent(url.pathname.split('/').slice(3).join('/'));
        const file = [...files.values()].find(({ path }) => path === name);
        return file ? new Response(file.bytes) : gone();
      }
      const [, bot = '', method = ''] = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname) ?? [];
      if (bot !== token || peer.revoked) return Response.json({ ok: false }, { status: 401 });
      if (method === 'getMe')
        return Response.json({
          ok: true,
          result: { id: 42, first_name: 'Koda', username: 'koda_bot', is_bot: true },
        });
      if (method === 'getFile') {
        const file = files.get(url.searchParams.get('file_id') ?? '');
        return file
          ? Response.json({
              ok: true,
              result: { file_path: file.path, file_size: file.size ?? file.bytes.length },
            })
          : Response.json({ ok: false }, { status: 400 });
      }
      if (method === 'getUpdates') {
        polls.push(url.searchParams.get('offset') ?? '');
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const due = () => updates.filter(({ update_id }) => update_id >= offset);
        const wait = url.searchParams.get('timeout') !== '0';
        if (due().length === 0 && !peer.taken && wait)
          await new Promise<void>((resolve, reject) => {
            const end = () => {
              waiting.delete(end);
              if (request.signal.aborted) reject(new Error('aborted'));
              else resolve();
            };
            waiting.add(end);
            request.signal.addEventListener('abort', end, { once: true });
          });
        if (peer.revoked) return Response.json({ ok: false }, { status: 401 });
        if (peer.taken) return Response.json({ ok: false }, { status: 409 });
        return Response.json({ ok: true, result: due() });
      }
      const what = await read(request, url);
      const bad = next();
      if (bad) {
        const answer = bad();
        if (answer.status !== 200) return answer;
        sent.push(what);
        return answer;
      }
      sent.push(what);
      return Response.json({ ok: true, result: { message_id: 9_000 + sent.length } });
    }) as Vendor,
  };
  return peer;
}

/** One connection to the Gateway, from Discord's side. */
class Line implements GuardedSocket {
  readonly got: { op: number; d: unknown }[] = [];
  private readonly queue: string[] = [];
  private wake: (() => void) | undefined;
  private code: number | undefined;
  private settle: (code: number) => void = () => undefined;
  readonly closed = new Promise<number>((resolve) => (this.settle = resolve));
  /** The code that the bot closed with. */
  left: number | undefined;

  constructor(
    readonly url: string,
    private readonly hear: (line: Line, op: number, d: unknown) => void,
  ) {}
  get isOpen() {
    return this.code === undefined;
  }
  push(op: number, d: unknown = null, extra: object = {}) {
    this.queue.push(JSON.stringify({ op, d, ...extra }));
    this.wake?.();
  }
  end(code: number) {
    if (!this.isOpen) return;
    this.code = code;
    this.settle(code);
    this.wake?.();
  }
  send(text: string) {
    const { op, d } = JSON.parse(text) as { op: number; d: unknown };
    this.got.push({ op, d });
    this.hear(this, op, d);
  }
  close(code = 1_000) {
    if (this.isOpen) this.left = code;
    this.end(code);
  }
  readonly messages = this.read();
  private async *read() {
    for (;;) {
      const text = this.queue.shift();
      if (text !== undefined) yield text;
      else if (!this.isOpen) return;
      else await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

const EPOCH = 1_420_070_400_000n;
export interface DiscordMessage {
  id: string;
  channel_id: string;
  content: string;
}

export function discordPeer(token: string) {
  const lines: Line[] = [];
  const sent: Sent[] = [];
  const history: DiscordMessage[] = [];
  const groups = new Set<string>();
  const { fail, next } = trouble();
  let serial = 0n;
  let sequence = 0;
  let current: Line | undefined;
  const peer = {
    vendor: 'discord' as const,
    host: 'discord.com',
    fields: { token },
    sent,
    lines,
    history,
    fail,
    now: () => 0,
    /** Answer a heartbeat. */
    alive: true,
    identified: 0,
    resumed: [] as { seq: number }[],
    reads: [] as string[],
    line: () => current,
    open: () => lines.filter(({ isOpen }) => isOpen).length,
    /** `deaf`: the message is only in the history, as while no session listens. */
    write(
      from: string,
      content: string,
      { chat, deaf = false, ...extra }: { chat?: string; deaf?: boolean } & object = {},
    ): string {
      serial += 1n;
      const id = String(((BigInt(peer.now()) - EPOCH) << 22n) + serial);
      const channel = chat ?? `9${from}`;
      if (chat) groups.add(chat);
      const message = {
        id,
        channel_id: channel,
        ...(chat ? { guild_id: '777' } : {}),
        type: 0,
        content,
        author: { id: from, username: `person-${from}`, global_name: `Person ${from}` },
        attachments: [],
        ...extra,
      };
      history.push(message);
      if (!deaf) peer.dispatch(message);
      return id;
    },
    /** Sends an event, also one that was sent before. */
    dispatch(message: object, t = 'MESSAGE_CREATE') {
      sequence += 1;
      current?.push(0, message, { s: sequence, t });
    },
    sockets: {
      open: ({ url, signal }: SocketRequest) => {
        const line = new Line(url, (from, op, d) => {
          if (op === 1 && peer.alive) from.push(11);
          if (op === 2) {
            peer.identified += 1;
            if ((d as { token: string }).token !== token) return from.end(4_004);
            sequence = 0;
            from.push(
              0,
              {
                session_id: `session-${String(peer.identified)}`,
                resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg',
                user: { id: '42' },
              },
              { s: (sequence += 1), t: 'READY' },
            );
          }
          if (op === 6) {
            peer.resumed.push({ seq: (d as { seq: number }).seq });
            from.push(0, null, { s: (sequence += 1), t: 'RESUMED' });
          }
        });
        signal.addEventListener('abort', () => line.end(1_006), { once: true });
        lines.push(line);
        current = line;
        line.push(10, { heartbeat_interval: 41_250 });
        return Promise.resolve(line);
      },
    } satisfies Pick<SocketTransport, 'open'>,
    handle: (async (request, url) => {
      if (request.headers.get('authorization') !== `Bot ${token}`)
        return Response.json({}, { status: 401 });
      const path = url.pathname.replace('/api/v10', '');
      if (path === '/users/@me') return Response.json({ id: '42', username: 'koda', bot: true });
      if (path === '/gateway/bot')
        return Response.json({ session_start_limit: { remaining: 900, reset_after: 0 } });
      const channel = /^\/channels\/(\d+)$/.exec(path)?.[1];
      if (channel) return Response.json({ id: channel, type: groups.has(channel) ? 0 : 1 });
      if (request.method === 'GET') {
        const from = /^\/channels\/(\d+)\/messages$/.exec(path)?.[1] ?? '';
        peer.reads.push(url.search);
        const before = url.searchParams.get('before');
        const after = url.searchParams.get('after');
        const limit = Number(url.searchParams.get('limit'));
        const all = history.filter(({ channel_id }) => channel_id === from);
        const rows = before
          ? all.filter(({ id }) => BigInt(id) < BigInt(before)).slice(-limit)
          : all.filter(({ id }) => BigInt(id) > BigInt(after ?? 0)).slice(0, limit);
        return Response.json(rows.reverse());
      }
      const what = await read(request, url);
      const bad = next()?.();
      if (bad && bad.status !== 200) return bad;
      sent.push(what);
      return bad ?? Response.json({ id: '1' });
    }) as Vendor,
  };
  return peer;
}

export function whatsappPeer(token: string, appSecret: string) {
  const sent: Sent[] = [];
  const uploads: Sent[] = [];
  const media = new Map<string, { bytes: Uint8Array<ArrayBuffer> | string; host?: string }>();
  const { fail, next } = trouble();
  const peer = {
    vendor: 'whatsapp' as const,
    host: 'graph.facebook.com',
    fields: { token, phoneNumberId: '4915123', appSecret },
    sent,
    uploads,
    media,
    fail,
    now: () => 0,
    templates: [] as object[],
    open: () => 0,
    files: ((request, url) => {
      const file = media.get(url.searchParams.get('mid') ?? '');
      return file && request.headers.get('authorization') === `Bearer ${token}`
        ? new Response(file.bytes)
        : gone();
    }) as Vendor,
    handle: (async (request, url) => {
      if (request.headers.get('authorization') !== `Bearer ${token}`)
        return Response.json({ error: { code: 190 } }, { status: 401 });
      const path = url.pathname.replace(/^\/v[\d.]+/, '');
      if (path === '/4915123')
        return Response.json({
          id: '4915123',
          verified_name: 'Shop',
          display_phone_number: '+49 151 23',
        });
      if (path.endsWith('/message_templates')) return Response.json({ data: peer.templates });
      if (request.method === 'GET') {
        const id = path.slice(1);
        const file = media.get(id);
        return file
          ? Response.json({
              url: `https://${file.host ?? 'lookaside.fbsbx.com'}/media?mid=${id}`,
              file_size: file.bytes.length,
            })
          : gone();
      }
      const what = await read(request, url);
      if (path.endsWith('/media')) {
        uploads.push(what);
        return Response.json({ id: `media-${String(uploads.length)}` });
      }
      const bad = next()?.();
      if (bad && bad.status !== 200) return bad;
      sent.push(what);
      return bad ?? Response.json({ messages: [{ id: 'wamid.out' }] });
    }) as Vendor,
  };
  return peer;
}

/** The words of a message that the bot sent, whatever the vendor calls the field. */
export const said = ({ json }: Sent): string => {
  const { text } = json;
  if (typeof text === 'object' && text !== null) return (text as { body: string }).body;
  return String(text ?? json['content'] ?? '');
};

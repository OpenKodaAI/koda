import * as z from 'zod';
import { asKodaError } from '../../../kernel';
import type {
  ChatMessage,
  HistoryLine,
  ReplyTarget,
  Transport,
  TransportHost,
  VendorAnswer,
} from '../ports';
import { connectGateway, type GatewayEnd, type Session } from './discord-gateway';
import { backoff, blobOf, pause, refuse } from './vendor';

/** Discord: the Gateway for what arrives, REST for the rest (L16 §5.12, L18 §5.14). */

const DAY = 24 * 3_600_000;
const EPOCH = 1_420_070_400_000n;
const HISTORY = 20;
const PAGE = 100;
/** Pages of one channel that are read back after a new session. */
const PAGES = 5;
const MiB = 1024 * 1024;
const VOICE = 1 << 13;
/** A connection that lasted this long was a good one. */
const STABLE = 60_000;
/** A wrong token, sharding, a version or intents that Discord does not allow. */
const FATAL = new Set([4_004, 4_010, 4_011, 4_012, 4_013, 4_014]);
/** The session itself is over. */
const NEW_SESSION = new Set([1_000, 1_001, 4_007, 4_009]);

const Snowflake = z.string().regex(/^\d{1,20}$/);
const Message = z.looseObject({
  id: Snowflake,
  channel_id: Snowflake,
  guild_id: Snowflake.optional(),
  webhook_id: Snowflake.optional(),
  type: z.number().int().optional(),
  content: z.string(),
  flags: z.number().int().optional(),
  author: z.looseObject({
    id: Snowflake,
    username: z.string(),
    global_name: z.string().nullish(),
    bot: z.boolean().optional(),
  }),
  attachments: z
    .array(z.looseObject({ url: z.string(), filename: z.string(), size: z.number().nonnegative() }))
    .optional(),
});
type Raw = z.infer<typeof Message>;
const Channel = z.looseObject({ type: z.number().int() });
const Slow = z.looseObject({ retry_after: z.number() });
const Start = z.looseObject({
  session_start_limit: z.looseObject({
    remaining: z.number(),
    reset_after: z.number().min(0).max(DAY),
  }),
});
const DIRECT = 1;

const timeOf = (id: string) => Number((BigInt(id) >> 22n) + EPOCH);
const nameOf = ({ author }: Raw) => author.global_name ?? author.username;
const pathOf = (channel: string) => `/channels/${encodeURIComponent(channel)}`;
const failing = (answer: VendorAnswer) =>
  refuse(answer, Slow.safeParse(answer.body).data?.retry_after ?? null);

function read(raw: Raw, group: boolean): ChatMessage | null {
  // 0 is a message and 19 a reply. The others are notes of Discord itself.
  if (raw.author.bot || raw.webhook_id || ![0, 19].includes(raw.type ?? 0)) return null;
  const voice = ((raw.flags ?? 0) & VOICE) !== 0;
  return {
    chatId: raw.channel_id,
    messageId: raw.id,
    senderId: raw.author.id,
    senderName: nameOf(raw),
    group,
    text: raw.content,
    files: (raw.attachments ?? []).map(({ url, filename, size }) => ({
      ref: url,
      name: filename,
      size,
      voice,
    })),
    sentAt: timeOf(raw.id),
  };
}

export function createDiscord(host: TransportHost): Transport {
  const { api, clock } = host;

  function receive(raw: unknown): void {
    const { data } = Message.safeParse(raw);
    if (!data) return;
    const message = read(data, data.guild_id !== undefined);
    host.receive(message ? [message] : [], [{ channel: data.channel_id, position: data.id }]);
  }

  async function page(channel: string, query: string, signal: AbortSignal): Promise<Raw[]> {
    const answer = await api.call({ path: `${pathOf(channel)}/messages?${query}`, signal });
    if (answer.status !== 200) failing(answer);
    // Discord gives the newest first.
    return z.array(Message).parse(answer.body).reverse();
  }

  /** Reads what a channel got while no session listened. REST does not name the server. */
  async function missed(channel: string, from: string, signal: AbortSignal): Promise<void> {
    let after = from;
    const answer = await api.call({ path: pathOf(channel), signal });
    if (answer.status !== 200) failing(answer);
    const group = Channel.parse(answer.body).type !== DIRECT;
    for (let i = 0; i < PAGES; i += 1) {
      const rows = await page(channel, `after=${after}&limit=${PAGE}`, signal);
      const last = rows.at(-1);
      if (!last) return;
      const fresh = rows.filter(({ id }) => timeOf(id) > clock.now() - DAY);
      host.receive(
        fresh.flatMap((row) => read(row, group) ?? []),
        // A live message may be further on already.
        BigInt(last.id) > BigInt(host.cursor(channel) ?? 0) ? [{ channel, position: last.id }] : [],
      );
      after = last.id;
      if (rows.length < PAGE) return;
    }
  }

  async function catchUp(
    places: readonly { channel: string; from: string | null }[],
    signal: AbortSignal,
  ): Promise<void> {
    for (const { channel, from } of places) {
      if (signal.aborted) return;
      if (from === null) continue;
      await missed(channel, from, signal).catch((error: unknown) => {
        if (!signal.aborted)
          host.logger.info('discord channel not read back', { code: asKodaError(error).code });
      });
    }
  }

  /** Too many new sessions in a day make Discord reset the token, so its own count is asked. */
  async function mayStart(signal: AbortSignal): Promise<void> {
    const answer = await api.call({ path: '/gateway/bot', signal });
    if (answer.status !== 200) failing(answer);
    const { remaining, reset_after: wait } = Start.parse(answer.body).session_start_limit;
    if (remaining < 1) await pause(clock, wait, signal);
  }

  async function run(signal: AbortSignal): Promise<void> {
    let session: Session | null = null;
    let tries = 0;
    let reading = Promise.resolve();
    host.state('connecting');
    while (!signal.aborted) {
      let end: GatewayEnd;
      const since = clock.now();
      try {
        if (!session) await mayStart(signal);
        end = await connectGateway(
          host,
          session,
          {
            ready(fresh) {
              host.state('online');
              if (!fresh) return;
              // Taken now: the next live message moves the position on.
              const places = host
                .chats()
                .map((channel) => ({ channel, from: host.cursor(channel) }));
              reading = reading.then(() => catchUp(places, signal));
            },
            message: receive,
          },
          signal,
        );
      } catch (error) {
        const { code } = asKodaError(error);
        if (code === 'integrations.account_expired') end = { code: 4_004, session: null };
        else end = { code: 1_006, session };
        if (!signal.aborted) host.logger.info('discord gateway failed', { code });
      }
      if (signal.aborted) break;
      if (end.code !== null && FATAL.has(end.code)) {
        host.state('failed');
        if (end.code === 4_004) host.rejected();
        break;
      }
      host.state('connecting');
      if (clock.now() - since > STABLE) tries = 0;
      session = end.code !== null && NEW_SESSION.has(end.code) ? null : end.session;
      await pause(clock, backoff((tries += 1), host.random), signal);
    }
    await reading;
  }

  const place = ({ messageId }: ReplyTarget) => ({
    message_reference: { message_id: messageId, fail_if_not_exists: false },
    allowed_mentions: { parse: [], replied_user: true },
  });

  async function post(
    { chatId }: ReplyTarget,
    body: { json: unknown } | { form: FormData },
    signal: AbortSignal,
  ): Promise<void> {
    const path = `${pathOf(chatId)}/messages`;
    const answer = await api.call({ path, method: 'POST', ...body, signal });
    if (answer.status !== 200) failing(answer);
  }

  return {
    textLimit: 2_000,
    downloadMax: 500 * MiB,
    run,
    fileLimit: () => 20 * MiB,
    // 4 turns the preview of links off (L09 §5.6.4).
    send: (target, content, signal) =>
      post(target, { json: { content, flags: 4, ...place(target) } }, signal),
    async sendFile(target, file, signal) {
      const form = new FormData();
      form.set('payload_json', JSON.stringify(place(target)));
      form.set('files[0]', await blobOf(file), file.name);
      await post(target, { form }, signal);
    },
    file: ({ ref, size }) => Promise.resolve({ ref, size: size ?? 0 }),
    async history({ chatId, messageId }, signal): Promise<HistoryLine[]> {
      const rows = await page(chatId, `before=${messageId}&limit=${HISTORY}`, signal);
      return rows.map((row) => ({
        messageId: row.id,
        senderId: row.author.id,
        senderName: nameOf(row),
        text: row.content,
      }));
    },
  };
}

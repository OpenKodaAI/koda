import * as z from 'zod';
import { asKodaError, KodaError } from '../../../kernel';
import type { ChatFile, ChatMessage, ReplyTarget, Transport, TransportHost } from '../ports';
import { telegramHtml, plainText } from '../text';
import { backoff, blobOf, pause, refuse } from './vendor';

/** Telegram's Bot API by long polling (L16 §5.12, L18 §5.14). */

const POLL_S = 50;
/** Another program reads the bot. It is asked again, slowly, because the person may stop it. */
const CONFLICT = 30_000;
const MB = 1_000_000;
const CURSOR = 'updates';

const Id = z.number().int();
const Photo = z.looseObject({ file_id: z.string(), file_size: z.number().optional() });
const FileSchema = Photo.extend({ file_name: z.string().optional() });
const Message = z.looseObject({
  message_id: Id,
  date: z.number(),
  chat: z.looseObject({ id: Id, type: z.string() }),
  from: z
    .looseObject({
      id: Id,
      is_bot: z.boolean(),
      first_name: z.string(),
      last_name: z.string().optional(),
    })
    .optional(),
  text: z.string().optional(),
  caption: z.string().optional(),
  photo: z.array(Photo).optional(),
  document: FileSchema.optional(),
  video: FileSchema.optional(),
  audio: FileSchema.optional(),
  voice: FileSchema.optional(),
});
const Updates = z.looseObject({
  result: z.array(z.looseObject({ update_id: Id, message: z.unknown() })),
});
const Me = z.looseObject({
  result: z.looseObject({ can_read_all_group_messages: z.boolean().catch(false) }),
});
const Refusal = z.looseObject({
  parameters: z.looseObject({ retry_after: z.number().optional() }).optional(),
});
const FileInfo = z.looseObject({
  result: z.looseObject({ file_path: z.string(), file_size: z.number().optional() }),
});

function filesOf(message: z.infer<typeof Message>): ChatFile[] {
  const files: ChatFile[] = [];
  const add = (file: z.infer<typeof FileSchema> | undefined, name: string, voice = false) => {
    if (file)
      files.push({
        ref: file.file_id,
        name: file.file_name ?? name,
        size: file.file_size ?? null,
        voice,
      });
  };
  // The same picture in several sizes, the largest last.
  add(message.photo?.at(-1), `photo-${message.message_id}.jpg`);
  add(message.document, `file-${message.message_id}`);
  add(message.video, `video-${message.message_id}.mp4`);
  add(message.audio, `audio-${message.message_id}.mp3`);
  add(message.voice, `voice-${message.message_id}.ogg`, true);
  return files;
}

function read(raw: unknown): ChatMessage | null {
  const { data } = Message.safeParse(raw);
  // Channels and anonymous admins have no person who could be paired.
  if (!data?.from || data.from.is_bot || !/^(private|group|supergroup)$/.test(data.chat.type))
    return null;
  return {
    chatId: String(data.chat.id),
    messageId: String(data.message_id),
    senderId: String(data.from.id),
    senderName: [data.from.first_name, data.from.last_name].filter(Boolean).join(' '),
    group: data.chat.type !== 'private',
    text: data.text ?? data.caption ?? '',
    files: filesOf(data),
    sentAt: data.date * 1_000,
  };
}

export function createTelegram(host: TransportHost): Transport {
  const { api, clock } = host;
  let listening = false;

  async function describe(signal: AbortSignal): Promise<boolean> {
    const answer = await api.call({ path: '/getMe', signal });
    if (answer.status !== 200) refuse(answer);
    host.readsGroupMessages(Me.parse(answer.body).result.can_read_all_group_messages);
    return true;
  }

  /** The time to wait before the next poll. */
  async function poll(signal: AbortSignal): Promise<number> {
    const query = new URLSearchParams({
      // The first answer comes at once, so replies do not wait for the next message of a person.
      timeout: String(listening ? POLL_S : 0),
      allowed_updates: '["message"]',
    });
    const offset = host.cursor(CURSOR);
    if (offset !== null) query.set('offset', offset);
    listening = false;
    const answer = await api.call({ path: `/getUpdates?${query}`, signal });
    if (answer.status === 409) {
      host.state('conflict');
      return CONFLICT;
    }
    if (answer.status !== 200)
      refuse(answer, Refusal.safeParse(answer.body).data?.parameters?.retry_after ?? null);
    listening = true;
    host.state('online');
    const { result } = Updates.parse(answer.body);
    const last = result.at(-1);
    if (last)
      host.receive(
        result.flatMap(({ message }) => read(message) ?? []),
        [{ channel: CURSOR, position: String(last.update_id + 1) }],
      );
    return 0;
  }

  async function run(signal: AbortSignal): Promise<void> {
    let tries = 0;
    let known = false;
    host.state('connecting');
    while (!signal.aborted) {
      let wait: number;
      try {
        known ||= await describe(signal);
        wait = await poll(signal);
        tries = 0;
      } catch (error) {
        if (signal.aborted) return;
        const { code, messageRef } = asKodaError(error);
        if (code === 'integrations.account_expired') {
          host.state('failed');
          host.rejected();
          return;
        }
        host.state('connecting');
        host.logger.info('telegram poll failed', { code });
        const seconds = Number(messageRef.params?.['seconds'] ?? 0);
        wait = Math.max(seconds * 1_000, backoff((tries += 1), host.random));
      }
      if (wait > 0) await pause(clock, wait, signal);
    }
  }

  const place = ({ chatId, messageId }: ReplyTarget) => ({
    chat_id: chatId,
    reply_parameters: { message_id: Number(messageId), allow_sending_without_reply: true },
  });

  async function post(
    path: string,
    body: { json: unknown } | { form: FormData },
    signal: AbortSignal,
  ): Promise<number> {
    const answer = await api.call({ path, method: 'POST', ...body, signal });
    if (answer.status !== 200 && answer.status !== 400)
      refuse(answer, Refusal.safeParse(answer.body).data?.parameters?.retry_after ?? null);
    return answer.status;
  }

  return {
    textLimit: 4_096,
    downloadMax: 20 * MB,
    run,
    fileLimit: () => 50 * MB,
    async send(target, text, signal) {
      const message = { ...place(target), link_preview_options: { is_disabled: true } };
      const html = { ...message, text: telegramHtml(text), parse_mode: 'HTML' };
      if ((await post('/sendMessage', { json: html }, signal)) === 200) return;
      // Refused, so nothing was sent: the marks may be at fault, and the words still count.
      const plain = { ...message, text: plainText(text) };
      if ((await post('/sendMessage', { json: plain }, signal)) !== 200)
        throw new KodaError('rpc.invalid_input');
    },
    async sendFile(target, file, signal) {
      const photo = /^image\/(png|jpeg)$/.test(file.mime) && file.size <= 10 * MB;
      const form = new FormData();
      const { chat_id, reply_parameters } = place(target);
      form.set('chat_id', chat_id);
      form.set('reply_parameters', JSON.stringify(reply_parameters));
      form.set(photo ? 'photo' : 'document', await blobOf(file), file.name);
      const status = await post(photo ? '/sendPhoto' : '/sendDocument', { form }, signal);
      if (status !== 200) throw new KodaError('rpc.invalid_input');
    },
    async file({ ref }, signal) {
      const query = new URLSearchParams({ file_id: ref });
      const answer = await api.call({ path: `/getFile?${query}`, signal });
      if (answer.status !== 200) refuse(answer);
      const { file_path, file_size } = FileInfo.parse(answer.body).result;
      return { ref: file_path, size: file_size ?? 0 };
    },
  };
}

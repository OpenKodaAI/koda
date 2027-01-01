import type { WhatsappTemplate } from '@koda/contracts/entities/chat-bridge';
import * as z from 'zod';
import { asKodaError, KodaError } from '../../../kernel';
import type { ReplyTarget, Transport, TransportHost, VendorAnswer } from '../ports';
import { whatsappText } from '../text';
import { blobOf, pause, refuse, slowed } from './vendor';
import { fillTemplate } from './whatsapp-template';

/** WhatsApp Cloud API: it sends here, and what arrives comes through the intake's webhook. */

const DAY = 24 * 3_600_000;
const LOOK = 60_000;
const MiB = 1024 * 1024;
export const BUSINESS = 'business';

const Refusal = z.looseObject({ error: z.looseObject({ code: z.number().int() }) });
const Media = z.looseObject({ url: z.string(), file_size: z.coerce.number().optional() });
const Uploaded = z.looseObject({ id: z.string() });
/** The window closed, throttling, and a token that no longer holds. */
const OUTSIDE = 131_047;
const SLOW = new Set([4, 80_007, 130_429, 131_048, 131_056]);
const TOKEN = new Set([0, 190]);

function failing(answer: VendorAnswer): never {
  const code = Refusal.safeParse(answer.body).data?.error.code;
  if (code === OUTSIDE) throw new KodaError('integrations.whatsapp_template_required');
  if (code !== undefined && SLOW.has(code)) throw slowed(answer.retryAfter ?? 30);
  if (code !== undefined && TOKEN.has(code)) throw new KodaError('integrations.account_expired');
  return refuse(answer);
}

/** What the vendor plays or shows. Everything else goes as a document. */
function kindOf(mime: string, size: number): 'image' | 'audio' | 'video' | 'document' {
  if (/^image\/(jpeg|png)$/.test(mime) && size <= 5 * MiB) return 'image';
  if (/^audio\/(aac|amr|mpeg|mp4)$/.test(mime) && size <= 16 * MiB) return 'audio';
  if (/^video\/(mp4|3gpp)$/.test(mime) && size <= 16 * MiB) return 'video';
  return 'document';
}

export function createWhatsapp(host: TransportHost): Transport {
  const { api, clock } = host;
  const number = `/${encodeURIComponent(host.externalId)}`;

  /** Nothing is kept open here. The state follows the webhook. */
  async function run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const webhook = host.webhook();
      host.state(
        webhook === 'verified' ? 'online' : webhook === 'waiting' ? 'connecting' : 'no-address',
      );
      await pause(clock, LOOK, signal);
    }
  }

  async function post(
    { chatId, senderId, messageId }: ReplyTarget,
    content: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<void> {
    const group = chatId !== senderId;
    const answer = await api.call({
      path: `${number}/messages`,
      method: 'POST',
      json: {
        messaging_product: 'whatsapp',
        recipient_type: group ? 'group' : 'individual',
        to: chatId,
        context: { message_id: messageId },
        ...content,
      },
      signal,
    });
    if (answer.status !== 200) failing(answer);
  }

  async function templateFor(
    template: WhatsappTemplate,
    text: string,
    signal: AbortSignal,
  ): Promise<ReturnType<typeof fillTemplate>> {
    const business = host.cursor(BUSINESS);
    if (business === null) return null;
    const query = new URLSearchParams({
      name: template.name,
      fields: 'name,language,status,components,parameter_format',
      limit: '100',
    });
    const path = `/${encodeURIComponent(business)}/message_templates?${query}`;
    const answer = await api.call({ path, signal });
    return answer.status === 200 ? fillTemplate(answer.body, template, text) : null;
  }

  return {
    textLimit: 4_096,
    downloadMax: 100 * MiB,
    run,
    fileLimit: () => 50 * MiB,
    send: (target, text, signal) =>
      post(
        target,
        { type: 'text', text: { body: whatsappText(text), preview_url: false } },
        signal,
      ),
    async sendFile(target, file, signal) {
      const kind = kindOf(file.mime, file.size);
      const form = new FormData();
      form.set('messaging_product', 'whatsapp');
      form.set('type', file.mime);
      form.set('file', await blobOf(file), file.name);
      const upload = { path: `${number}/media`, method: 'POST' as const, form, signal };
      const answer = await api.call(upload).catch((error: unknown) => {
        // Nobody sees an upload, so it may be done again.
        const lost = asKodaError(error).code === 'run.outcome_unknown';
        throw lost ? new KodaError('net.unreachable') : error;
      });
      if (answer.status >= 500) throw new KodaError('net.unreachable');
      if (answer.status !== 200) failing(answer);
      const stored = Uploaded.safeParse(answer.body);
      if (!stored.success) throw new KodaError('net.unreachable');
      const { id } = stored.data;
      const named = kind === 'document' ? { id, filename: file.name } : { id };
      await post(target, { type: kind, [kind]: named }, signal);
    },
    async file({ ref }, signal) {
      const answer = await api.call({ path: `/${encodeURIComponent(ref)}`, signal });
      if (answer.status !== 200) failing(answer);
      const { url, file_size } = Media.parse(answer.body);
      return { ref: url, size: file_size ?? 0 };
    },
    template: {
      windowMs: DAY,
      async send(target, template, text, signal) {
        // Groups take no template.
        if (target.chatId !== target.senderId) return null;
        const filled = await templateFor(template, text, signal);
        if (!filled) return null;
        await post(target, { type: 'template', template: filled.template }, signal);
        return filled.whole ? 'whole' : 'part';
      },
    },
  };
}

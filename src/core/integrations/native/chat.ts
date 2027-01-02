import * as z from 'zod';
import { KodaError } from '../../kernel';
import { invalid, unavailable } from './auth';
import { extra, identifier, label, page, parse } from './validation';
import { operation } from './operation';
import { post, type Client } from './request';

/** Tools of the three chat bridges (L16 §5.12). What a person writes to a bot is L18's work. */

/** Graph API version of every WhatsApp call. */
export const WHATSAPP_API = '/v24.0';
const DISCORD_API = '/api/v10';

const chat = z.string().regex(/^(?:-?\d{1,20}|@\w{1,64})$/);
const snowflake = z.string().regex(/^\d{1,20}$/);
const attachments = z.array(z.string().min(1).max(32_768)).max(10).optional();
const single = (data: unknown) => ({ ...post(data), singleAttempt: true as const });

async function multipart(form: FormData) {
  const encoded = new Response(form);
  return {
    method: 'POST',
    singleAttempt: true as const,
    headers: { 'Content-Type': encoded.headers.get('content-type') ?? '' },
    body: new Uint8Array(await encoded.arrayBuffer()),
  };
}

/** Every file is read before the first message goes, so a missing one sends nothing. */
async function filesOf(c: Client, names: readonly string[] | undefined) {
  if (!names?.length) return [];
  if (!c.readAttachment) return unavailable();
  const files = [];
  for (const name of names) files.push(await c.readAttachment(name, c.signal));
  return files.map(({ bytes, mime, name }) => ({
    name,
    blob: new Blob([Uint8Array.from(bytes)], { type: mime }),
  }));
}

const telegramMessage = z
  .strictObject({
    chat_id: chat,
    text: z.string().min(1).max(4_096).optional(),
    attachments,
    link_preview_options: z.strictObject({ is_disabled: z.boolean() }).optional(),
  })
  .refine(({ text, attachments: files }) => text !== undefined || (files?.length ?? 0) > 0);
const TelegramSent = z.object({
  ok: z.literal(true),
  result: z.object({ message_id: identifier }),
});

const telegramSend = operation(
  telegramMessage,
  z.object({ id: identifier, messages: z.array(identifier) }),
  async (c, { attachments: names, ...message }) => {
    const files = await filesOf(c, names);
    const messages: string[] = [];
    try {
      if (message.text !== undefined) {
        const { data } = await c.json('/sendMessage', single(message));
        messages.push(parse(TelegramSent, data).result.message_id);
      }
      for (const { name, blob } of files) {
        const form = new FormData();
        form.set('chat_id', message.chat_id);
        form.set('document', blob, name);
        const { data } = await c.json('/sendDocument', await multipart(form));
        messages.push(parse(TelegramSent, data).result.message_id);
      }
    } catch (error) {
      // Part of it is in the chat already, so a second try would repeat it.
      if (messages.length > 0) throw new KodaError('run.outcome_unknown');
      throw error;
    }
    return { id: messages[0], messages };
  },
  ({ id }) => id,
);
export const telegramTools = {
  send_message: telegramSend,
  reply: telegramSend,
  reply_group: telegramSend,
};

const discordSend = operation(
  z.strictObject({
    channel_id: snowflake,
    content: z.string().min(1).max(2_000),
    attachments,
    flags: z.literal(4).optional(),
  }),
  z.object({ id: identifier }),
  async (c, { channel_id, attachments: names, ...message }) => {
    const path = `${DISCORD_API}/channels/${channel_id}/messages`;
    const files = await filesOf(c, names);
    // The text of a model never notifies a role or everybody.
    const payload = { ...message, allowed_mentions: { parse: [] } };
    if (files.length === 0) return (await c.json(path, single(payload))).data;
    const form = new FormData();
    form.set('payload_json', JSON.stringify(payload));
    files.forEach(({ name, blob }, index) => form.set(`files[${index}]`, blob, name));
    return (await c.json(path, await multipart(form))).data;
  },
  ({ id }) => id,
);
export const discordTools = {
  read_messages: operation(
    z.strictObject({ channel: snowflake }),
    z.array(
      z.object({
        id: identifier,
        content: z.string().max(8192),
        timestamp: extra(label),
        author: extra(z.object({ username: extra(label), global_name: extra(label) })),
        attachments: extra(
          z.array(
            z.object({ filename: extra(label), url: extra(page), content_type: extra(label) }),
          ),
        ),
      }),
    ),
    async (c, a) => (await c.json(`${DISCORD_API}/channels/${a.channel}/messages`)).data,
  ),
  list_guilds: operation(
    z.strictObject({}),
    z.array(z.object({ id: identifier, name: label })).max(200),
    async (c) => (await c.json(`${DISCORD_API}/users/@me/guilds`)).data,
  ),
  list_channels: operation(
    z.strictObject({ guild_id: snowflake }),
    z.array(z.object({ id: identifier, name: label.nullish(), type: z.int() })).max(1_000),
    async (c, a) => (await c.json(`${DISCORD_API}/guilds/${a.guild_id}/channels`)).data,
  ),
  send_message: discordSend,
  reply: discordSend,
  add_reaction: operation(
    z.strictObject({
      channel_id: snowflake,
      message_id: snowflake,
      emoji: z.string().min(1).max(64),
    }),
    z.object({}),
    async (c, { channel_id, message_id, emoji }) => {
      const path = `${DISCORD_API}/channels/${channel_id}/messages/${message_id}/reactions`;
      await c.send(`${path}/${encodeURIComponent(emoji)}/@me`, { method: 'PUT' });
      return {};
    },
  ),
};

const phone = z.string().regex(/^\d{5,20}$/);
const template = z.string().regex(/^[a-z0-9_]{1,512}$/);
const language = z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/);

/** The vendor also says so. A window that is known to be closed costs no call. */
async function whatsappSend(c: Client, to: string, content: Record<string, unknown>) {
  const { phoneNumberId, chats } = c;
  if (!phoneNumberId) return invalid();
  if (content['type'] === 'text' && chats?.windowOpen(to) === false)
    throw new KodaError('integrations.whatsapp_template_required');
  const body = { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...content };
  const { data } = await c.json(`${WHATSAPP_API}/${phoneNumberId}/messages`, single(body));
  return parse(z.object({ messages: z.array(z.object({ id: identifier })).min(1) }), data)
    .messages[0];
}

export const whatsappTools = {
  list_conversations: operation(
    z.strictObject({}),
    z.array(
      z.object({
        to: z.string(),
        name: z.string(),
        lastMessageAt: z.string(),
        windowOpen: z.boolean(),
      }),
    ),
    (c) => Promise.resolve(c.chats?.list() ?? []),
  ),
  list_templates: operation(
    z.strictObject({}),
    z.array(
      z.object({
        name: z.string(),
        language: z.string(),
        status: z.string(),
        category: z.string(),
      }),
    ),
    async (c) => {
      const business = c.chats?.businessId();
      if (!business) return unavailable();
      const query = 'fields=name,language,status,category&limit=200';
      const path = `${WHATSAPP_API}/${encodeURIComponent(business)}/message_templates?${query}`;
      return parse(z.object({ data: z.array(z.unknown()) }), (await c.json(path)).data).data;
    },
  ),
  send_text: operation(
    z.strictObject({
      to: phone,
      text: z.string().min(1).max(4_096),
      preview_url: z.literal(false).optional(),
    }),
    z.object({ id: identifier }),
    (c, { to, text }) =>
      whatsappSend(c, to, { type: 'text', text: { body: text, preview_url: false } }),
    ({ id }) => id,
  ),
  send_template: operation(
    z.strictObject({
      to: phone,
      name: template,
      language,
      parameters: z.array(z.string().min(1).max(1_024)).max(20).optional(),
      preview_url: z.literal(false).optional(),
    }),
    z.object({ id: identifier }),
    (c, { to, name, language: code, parameters }) =>
      whatsappSend(c, to, {
        type: 'template',
        template: {
          name,
          language: { code },
          ...(parameters?.length
            ? {
                components: [
                  { type: 'body', parameters: parameters.map((text) => ({ type: 'text', text })) },
                ],
              }
            : {}),
        },
      }),
    ({ id }) => id,
  ),
};

export async function chatIdentity(c: Client) {
  if (c.id === 'discord') {
    const { data } = await c.json(`${DISCORD_API}/users/@me`);
    const me = parse(z.object({ id: identifier, username: label, bot: z.literal(true) }), data);
    return { externalId: me.id, name: me.username, handle: me.username };
  }
  if (!c.phoneNumberId || !/^\d{1,30}$/.test(c.phoneNumberId)) return invalid();
  const path = `${WHATSAPP_API}/${c.phoneNumberId}?fields=id,verified_name,display_phone_number`;
  const number = parse(
    z.object({ id: identifier, verified_name: label.nullish(), display_phone_number: label }),
    (await c.json(path)).data,
  );
  // The number of another account would take this one's messages.
  if (number.id !== c.phoneNumberId) return invalid();
  return {
    externalId: number.id,
    name: number.verified_name ?? number.display_phone_number,
    handle: number.display_phone_number,
  };
}

import * as z from 'zod';
import { operation, slug, message, created } from './operation';
import { label, parse } from './identity';
import { fileLimit, post, type Client } from './request';
import { deliver } from './files';
import { invalid } from './auth';
import { facts, mailFacts, summaries } from './gmail-facts';
import { KodaError } from '../../kernel';
const base = '/gmail/v1/users/me/';
const addresses = z.array(z.email().max(254)).min(1).max(50);
const fields = {
  to: addresses,
  cc: addresses.optional(),
  bcc: addresses.optional(),
  subject: label,
  body: message,
};
const mail = z.strictObject(fields);
function encode(input: z.infer<typeof mail>, reference?: string) {
  const headers = ['To: ' + input.to.join(', ')];
  if (input.cc) headers.push('Cc: ' + input.cc.join(', '));
  if (input.bcc) headers.push('Bcc: ' + input.bcc.join(', '));
  if (reference) headers.push('In-Reply-To: ' + reference, 'References: ' + reference);
  headers.push(
    'Subject: =?UTF-8?B?' + Buffer.from(input.subject).toString('base64') + '?=',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(input.body)
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '',
  );
  return Buffer.from(headers.join('\r\n')).toString('base64url');
}
const body = z.object({
  data: z
    .string()
    .regex(/^[a-zA-Z0-9_-]*={0,2}$/)
    .optional(),
  attachmentId: slug.optional(),
  size: z.int().nonnegative().optional(),
});
const part = z.object({
  mimeType: label,
  filename: label.or(z.literal('')).optional(),
  body: body.optional(),
  parts: z.array(z.unknown()).max(100).optional(),
  headers: z.array(z.object({ name: label, value: z.string().max(16384) })).optional(),
});
const metadata = z.object({ id: slug, threadId: slug.optional(), payload: part });
const attachment = z.object({ name: label, blobId: label });
async function readMessage(c: Client, id: string) {
  const path = base + 'messages/' + id;
  const data = parse(metadata, (await c.json(path + '?format=full')).data);
  if (data.id !== id) return invalid();
  const parts = [data.payload];
  const text: string[] = [];
  const attachments: z.infer<typeof attachment>[] = [];
  let total = 0;
  for (const current of parts) {
    for (const child of current.parts ?? []) {
      if (parts.length >= 100) return invalid();
      parts.push(parse(part, child));
    }
    const { filename, mimeType, body: content } = current;
    if (!content || (!filename && !mimeType.startsWith('text/'))) continue;
    if ((content.size ?? 0) > fileLimit) throw new KodaError('net.too_large');
    let encoded = content.data;
    if (content.attachmentId) {
      const response = await c.send(
        path + '/attachments/' + content.attachmentId,
        {},
        Math.ceil((fileLimit * 4) / 3) + 4096,
      );
      try {
        encoded = parse(body, JSON.parse(response.bytes.toString())).data;
      } catch {
        return invalid();
      }
    }
    if (encoded === undefined) return invalid();
    const bytes = Buffer.from(encoded, 'base64url');
    if (
      bytes.toString('base64url') !== encoded.replace(/=+$/, '') ||
      (content.size !== undefined && bytes.length !== content.size)
    )
      return invalid();
    total += bytes.length;
    if (total > fileLimit) throw new KodaError('net.too_large');
    if (filename)
      attachments.push(
        parse(attachment, {
          name: filename,
          ...(await deliver(c, bytes, filename, mimeType, true)),
        }),
      );
    else text.push(bytes.toString('utf8'));
  }
  const headers = data.payload.headers?.filter((h) =>
    /^(subject|message-id|from|to|date)$/i.test(h.name),
  );
  return {
    id,
    text: text.join('\n'),
    attachments,
    threadId: data.threadId,
    headers,
    ...facts(data.payload.headers ?? []),
  };
}
const modify = { id: slug };
const labels = z.array(slug).min(1).max(100);
const token = z.string().min(1).max(4096).optional();
export const gmailTools = {
  search_threads: operation(
    z.strictObject({ q: label, pageToken: token }),
    z.object({
      threads: z
        .array(z.object({ id: slug, snippet: z.string().max(8192).optional(), ...mailFacts.shape }))
        .optional(),
      nextPageToken: token,
    }),
    async (c, a) => {
      const query = new URLSearchParams({
        q: a.q,
        ...(a.pageToken ? { pageToken: a.pageToken } : {}),
      });
      return summaries(c, (await c.json(base + 'threads?' + query)).data);
    },
  ),
  read_message: operation(
    z.strictObject(modify),
    z.object({
      id: slug,
      text: z.string(),
      attachments: z.array(attachment),
      threadId: slug.optional(),
      headers: part.shape.headers,
      ...mailFacts.shape,
    }),
    (c, a) => readMessage(c, a.id),
  ),
  list_labels: operation(
    z.strictObject({}),
    z.object({ labels: z.array(z.object({ id: slug, name: label })) }),
    async (c) => (await c.json(base + 'labels')).data,
  ),
  create_draft: operation(
    mail,
    created,
    async (c, a) => (await c.json(base + 'drafts', post({ message: { raw: encode(a) } }))).data,
    (d) => d.id,
  ),
  send_draft: operation(
    z.strictObject({ ...fields, draftId: slug }),
    created,
    async (c, a) =>
      (await c.json(base + 'drafts/send', post({ id: a.draftId, message: { raw: encode(a) } })))
        .data,
    (d) => d.id,
  ),
  reply: operation(
    z.strictObject({
      ...fields,
      threadId: slug,
      messageId: z.string().regex(/^<[^<>\s]{1,255}>$/),
    }),
    created,
    async (c, a) =>
      (
        await c.json(
          base + 'messages/send',
          post({ threadId: a.threadId, raw: encode(a, a.messageId) }),
        )
      ).data,
    (d) => d.id,
  ),
  label: operation(
    z.strictObject({ ...modify, addLabelIds: labels }),
    created,
    async (c, a) =>
      (await c.json(base + 'messages/' + a.id + '/modify', post({ addLabelIds: a.addLabelIds })))
        .data,
  ),
  archive: operation(
    z
      .strictObject({ id: slug.optional(), threadId: slug.optional() })
      .refine((a) => (a.id === undefined) !== (a.threadId === undefined)),
    created,
    async (c, a) => {
      const item = a.threadId ? 'threads/' + a.threadId : 'messages/' + String(a.id);
      return (await c.json(base + item + '/modify', post({ removeLabelIds: ['INBOX'] }))).data;
    },
  ),
};

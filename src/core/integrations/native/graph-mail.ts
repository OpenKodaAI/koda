import * as z from 'zod';
import { KodaError } from '../../kernel';
import { deliver } from './files';
import {
  addresses,
  flag,
  instant,
  link,
  outlookId,
  paged,
  pageToken,
  people,
  person,
  query,
  recipients,
  root,
  text,
} from './graph-shape';
import { extra, label, parse } from './validation';
import { message, operation } from './operation';
import { outlook, preferences } from './outlook';
import { fileLimit, post, type Client } from './request';

const fields = {
  id: outlookId,
  subject: text,
  from: person,
  toRecipients: people,
  ccRecipients: people,
  receivedDateTime: instant,
  isRead: flag,
  isDraft: flag,
  hasAttachments: flag,
  bodyPreview: text,
  webLink: link,
  conversationId: text,
};
const select = Object.keys(fields).join(',');
type People = z.infer<typeof people>;
function named<T extends { toRecipients?: People; ccRecipients?: People }>(data: T) {
  const { toRecipients, ccRecipients, ...rest } = data;
  return { ...rest, to: toRecipients, cc: ccRecipients };
}
const mail = z.object(fields).transform(named);
const size = extra(z.int().nonnegative());
const attachment = z.object({
  '@odata.type': text,
  id: outlookId,
  name: text,
  contentType: extra(z.string().regex(/^[ -~]{1,255}$/)),
  size,
  isInline: flag,
});
/** The name as the workspace takes it: no path, no control characters. */
const fileName = (name = 'attachment') =>
  name === '.' || name === '..'
    ? 'attachment'
    : name.replace(/[\\/:\p{Cc}\p{Cf}]/gu, '_').slice(0, 255);
/** What a message carries. A file comes with its bytes, as far as they fit in the limit of a result. */
async function attachments(c: Client, messageId: string) {
  const path = '/messages/' + encodeURIComponent(messageId) + '/attachments';
  const wanted = query({ $select: 'id,name,contentType,size,isInline', $top: '100' });
  const found: { name: string; mimeType?: string; size?: number; blobId?: string }[] = [];
  let left = fileLimit;
  for (const item of parse(paged(attachment), await outlook(c, path + wanted)).items) {
    if (item.isInline) continue;
    const name = fileName(item.name);
    const about = {
      name,
      ...(item.contentType === undefined ? {} : { mimeType: item.contentType }),
      ...(item.size === undefined ? {} : { size: item.size }),
    };
    if (item['@odata.type'] !== '#microsoft.graph.fileAttachment' || (item.size ?? 0) > left) {
      found.push(about);
      continue;
    }
    const raw = root + '/me' + path + '/' + encodeURIComponent(item.id) + '/$value';
    const { bytes } = await c.send(raw, { headers: preferences }, left);
    left -= bytes.length;
    const mime = item.contentType ?? 'application/octet-stream';
    found.push({ ...about, ...(await deliver(c, bytes, name, mime, true)) });
  }
  return found;
}
async function read(c: Client, messageId: string) {
  const path = '/messages/' + encodeURIComponent(messageId);
  const schema = z.looseObject({
    hasAttachments: flag,
    body: z.object({ content: z.string() }).optional(),
  });
  const data = parse(schema, await outlook(c, path + query({ $select: select + ',body' })));
  return {
    ...data,
    text: data.body?.content ?? '',
    attachments: data.hasAttachments ? await attachments(c, messageId) : [],
  };
}
const folder = outlookId.describe(
  'An id of list_mail_folders, or inbox, sentitems, drafts, archive, junkemail or deleteditems',
);
const receivers = { to: addresses, cc: addresses.optional(), bcc: addresses.optional() };
const letter = { ...receivers, subject: label, body: message };
/** Every field is written, so nobody gets a message whom the call does not name. */
const receiving = (a: { to: string[]; cc?: string[] | undefined; bcc?: string[] | undefined }) => ({
  toRecipients: recipients(a.to),
  ccRecipients: recipients(a.cc),
  bccRecipients: recipients(a.bcc),
});
const plain = (content: string) => ({ body: { contentType: 'text', content } });
/** Writes the draft as the call says it, and sends exactly that. */
async function send(c: Client, draft: string, data: object, withAttachments: boolean) {
  const path = '/messages/' + encodeURIComponent(draft);
  const schema = z.looseObject({ isDraft: flag, hasAttachments: flag });
  const ready = parse(schema, await outlook(c, path, post(data, 'PATCH')));
  if (ready.isDraft !== true || (ready.hasAttachments && !withAttachments))
    throw new KodaError('tool.invalid_input');
  await outlook(c, path + '/send', { method: 'POST' });
  return ready;
}
const sent = z
  .object(fields)
  .pick({ id: true, subject: true, toRecipients: true, ccRecipients: true, conversationId: true })
  .transform(named);
const moved = async (c: Client, messageId: string, destinationId: string) =>
  outlook(c, '/messages/' + encodeURIComponent(messageId) + '/move', post({ destinationId }));

export const graphMailTools = {
  search_messages: operation(
    z.strictObject({
      query: z
        .string()
        .trim()
        .min(1)
        .max(1024)
        .describe('Words, or KQL as in from:ada subject:plan. Without it: the newest messages')
        .optional(),
      folderId: folder.optional(),
      pageToken,
    }),
    paged(mail),
    (c, a) => {
      const inside = a.folderId ?? (a.query ? undefined : 'inbox');
      const path = inside ? '/mailFolders/' + encodeURIComponent(inside) : '';
      const order = a.query
        ? { $search: '"' + a.query.replace(/["\\]/g, '\\$&') + '"' }
        : { $orderby: 'receivedDateTime desc' };
      return outlook(
        c,
        path + '/messages' + query({ $select: select, $top: '25', ...order }, a.pageToken),
      );
    },
  ),
  read_message: operation(
    z.strictObject({ messageId: outlookId }),
    z
      .object({
        ...fields,
        text: z.string(),
        attachments: z.array(
          z.object({
            name: z.string(),
            mimeType: z.string().optional(),
            size,
            blobId: z.string().optional(),
          }),
        ),
      })
      .transform(named),
    (c, a) => read(c, a.messageId),
  ),
  list_mail_folders: operation(
    z.strictObject({ pageToken }),
    paged(
      z.object({ id: outlookId, displayName: text, unreadItemCount: size, totalItemCount: size }),
    ),
    (c, a) =>
      outlook(
        c,
        '/mailFolders' +
          query(
            { $select: 'id,displayName,unreadItemCount,totalItemCount', $top: '100' },
            a.pageToken,
          ),
      ),
  ),
  create_draft: operation(
    z.strictObject(letter),
    mail,
    (c, a) =>
      outlook(c, '/messages', post({ subject: a.subject, ...plain(a.body), ...receiving(a) })),
    (d) => d.id,
  ),
  archive_message: operation(z.strictObject({ messageId: outlookId }), mail, (c, a) =>
    moved(c, a.messageId, 'archive'),
  ),
  move_message: operation(
    z.strictObject({ messageId: outlookId, folderId: folder }),
    mail,
    (c, a) => moved(c, a.messageId, a.folderId),
  ),
  send_draft: operation(
    z.strictObject({
      ...letter,
      draftId: outlookId,
      withAttachments: z
        .boolean()
        .default(false)
        .describe('True when the draft has files and they go too'),
    }),
    sent,
    (c, a) =>
      send(
        c,
        a.draftId,
        { subject: a.subject, ...plain(a.body), ...receiving(a) },
        a.withAttachments,
      ),
    (d) => d.id,
  ),
  reply: operation(
    z.strictObject({ ...receivers, messageId: outlookId, body: message }),
    sent,
    async (c, a) => {
      const path = '/messages/' + encodeURIComponent(a.messageId) + '/createReply';
      // Outlook puts the comment above the conversation and adds its own recipients, which go again.
      const draft = parse(
        z.object({ id: outlookId }),
        await outlook(c, path, post({ comment: a.body })),
      );
      return send(c, draft.id, receiving(a), true);
    },
    (d) => d.id,
  ),
};

import * as z from 'zod';
import { chatId, instant, link, paged, pageToken, query, root, text } from './graph-shape';
import { message, operation } from './operation';
import { post } from './request';
import { extra } from './validation';

const signs: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
const breaks = new Set(['br', '/p', '/div', '/li']);
function sign(whole: string, code?: string, name?: string) {
  const point = Number(code);
  if (code) return point > 31 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  return signs[name ?? ''] ?? whole;
}
/** Teams writes a message as HTML. What is left is its text, with the emoji that it shows. */
function words(body: { contentType?: string | undefined; content: string }) {
  if (body.contentType !== 'html') return body.content;
  return body.content
    .replace(/<(\/?[a-z][a-z0-9]*)([^<>]*)>/gi, (_, tag: string, attributes: string) => {
      const name = tag.toLowerCase();
      if (name === 'emoji') return /\balt="([^"]*)"/.exec(attributes)?.[1] ?? '';
      return breaks.has(name) ? '\n' : '';
    })
    .replace(/&(?:#(\d{1,7})|([a-z]+));/g, sign)
    .trim();
}
const body = z.object({ contentType: text, content: z.string().max(1024 * 1024) }).transform(words);
const author = extra(
  z
    .object({ user: z.object({ id: text, displayName: text }) })
    .transform(({ user }) => ({ id: user.id, name: user.displayName })),
);
const file = z
  .object({ name: text, contentUrl: link })
  .transform((a) => ({ name: a.name, webUrl: a.contentUrl }));
const entry = z.object({
  id: z.string().min(1).max(256),
  messageType: text,
  deletedDateTime: text,
  createdDateTime: instant,
  from: author,
  body: body.optional(),
  attachments: extra(z.array(file).max(100)),
  webUrl: link,
});
const said = ({
  body: content,
  messageType: _,
  deletedDateTime: __,
  ...rest
}: z.infer<typeof entry>) => ({
  ...rest,
  text: content ?? '',
});
const chat = z
  .object({
    id: chatId,
    topic: text,
    chatType: text,
    webUrl: link,
    lastUpdatedDateTime: instant,
    members: extra(
      z
        .array(
          z
            .object({ displayName: text, email: text })
            .transform((one) => ({ name: one.displayName, address: one.email })),
        )
        .max(1000),
    ),
    lastMessagePreview: extra(
      z
        .object({ createdDateTime: instant, from: author, body })
        .transform(({ body: content, ...rest }) => ({
          ...rest,
          text: content,
        })),
    ),
    viewpoint: extra(z.object({ lastMessageReadDateTime: instant })),
  })
  .transform(({ viewpoint, lastMessagePreview, ...rest }) => {
    const [read, last] = [viewpoint?.lastMessageReadDateTime, lastMessagePreview?.createdDateTime];
    const unread = read && last ? Date.parse(read) < Date.parse(last) : undefined;
    return { ...rest, lastMessage: lastMessagePreview, unread };
  });
const at = (id: string) => root + '/chats/' + encodeURIComponent(id) + '/messages';

export const graphTeamsTools = {
  list_chats: operation(z.strictObject({ pageToken }), paged(chat), async (c, a) => {
    const wanted = {
      $expand: 'members,lastMessagePreview',
      $orderby: 'lastMessagePreview/createdDateTime desc',
      $top: '25',
    };
    return (await c.json(root + '/me/chats' + query(wanted, a.pageToken))).data;
  }),
  read_chat: operation(
    z.strictObject({ chatId, pageToken }),
    paged(entry).transform(({ items, nextPageToken }) => ({
      // Graph also lists who joined, and messages that were taken back.
      items: items.filter((m) => m.messageType === 'message' && !m.deletedDateTime).map(said),
      nextPageToken,
    })),
    async (c, a) => (await c.json(at(a.chatId) + query({ $top: '30' }, a.pageToken))).data,
  ),
  send_chat_message: operation(
    z.strictObject({ chatId, text: message }),
    entry.transform(said),
    async (c, a) =>
      (await c.json(at(a.chatId), post({ body: { contentType: 'text', content: a.text } }))).data,
    (d) => d.id,
  ),
};

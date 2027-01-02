import * as z from 'zod';
import { KodaError } from '../../kernel';
import { invalid } from './auth';
import { extra, label, page, parse } from './validation';
import { slug, operation } from './operation';
import { post, type Client } from './request';
const base = '/youtube/v3/';
const title = z.string().max(512);
const snippet = z.object({
  title,
  description: z.string().max(10000).optional(),
  channelId: slug.optional(),
  publishedAt: label.optional(),
  channelTitle: extra(label),
  thumbnails: extra(z.object({ medium: extra(z.object({ url: page })) })),
});
const count = extra(z.string().regex(/^\d{1,20}$/));
const item = z.object({
  id: slug,
  snippet,
  contentDetails: extra(z.object({ duration: extra(label) })),
  statistics: extra(z.object({ viewCount: count, likeCount: count, subscriberCount: count })),
});
const token = z.string().min(1).max(2048).optional();
const fields = { pageToken: token };
const playlist = z.object({
  id: label,
  snippet: snippet.partial({ title: true }).extend({ resourceId: z.object({ videoId: label }) }),
});
function list(type: string, params: Record<string, string>, pageToken?: string) {
  return (
    base +
    type +
    '?' +
    new URLSearchParams({
      part: 'snippet',
      ...params,
      maxResults: '50',
      ...(pageToken ? { pageToken } : {}),
    })
  );
}
/** The channel of the account. A person who only watches has none, and `items` is then left out. */
export async function findChannel(c: Client) {
  const data = parse(
    z.object({ items: z.array(item).max(1).optional() }),
    (await c.json(base + 'channels?part=snippet&mine=true')).data,
  );
  return data.items?.[0];
}
async function ownChannel(c: Client) {
  return (await findChannel(c)) ?? invalid();
}
async function ownedVideo(c: Client, id: string) {
  if (c.key) throw new KodaError('integrations.scope_missing');
  const channel = await ownChannel(c);
  const video = parse(
    z.object({ items: z.array(item).length(1) }),
    (await c.json(base + 'videos?part=snippet&id=' + id)).data,
  ).items[0]!;
  if (video.id !== id || video.snippet.channelId !== channel.id)
    throw new KodaError('integrations.account_mismatch');
}
function get(type: string) {
  return operation(
    z.strictObject({ id: slug }),
    z.object({ items: z.array(item) }),
    async (c, a) =>
      (await c.json(base + type + '?part=snippet,contentDetails,statistics&id=' + a.id)).data,
  );
}
export const youtubeTools = {
  search: operation(
    z.strictObject({ ...fields, q: label }),
    z.object({
      items: z.array(z.object({ id: z.object({ videoId: slug }), snippet })),
      nextPageToken: token,
    }),
    async (c, a) => (await c.json(list('search', { q: a.q, type: 'video' }, a.pageToken))).data,
  ),
  get_video: get('videos'),
  get_channel: get('channels'),
  list_playlist_items: operation(
    z.strictObject({ ...fields, playlistId: slug }),
    z.object({ items: z.array(playlist), nextPageToken: token }),
    async (c, a) =>
      (await c.json(list('playlistItems', { playlistId: a.playlistId }, a.pageToken))).data,
  ),
  update_video: operation(
    z.strictObject({
      id: slug,
      title: label.max(100),
      categoryId: slug,
      description: z.string().max(5000),
      tags: z.array(label).max(100),
    }),
    item,
    async (c, { id, ...snippet }) => {
      await ownedVideo(c, id);
      return (await c.json(base + 'videos?part=snippet', post({ id, snippet }, 'PUT'))).data;
    },
  ),
  get_captions: operation(
    z.strictObject({ videoId: slug, captionId: slug }),
    z.object({ text: z.string().max(1000000) }),
    async (c, a) => {
      await ownedVideo(c, a.videoId);
      const tracks = parse(
        z.object({ items: z.array(z.object({ id: slug, snippet: z.object({ videoId: slug }) })) }),
        (await c.json(base + 'captions?part=snippet&videoId=' + a.videoId)).data,
      );
      if (!tracks.items.some((t) => t.id === a.captionId && t.snippet.videoId === a.videoId))
        throw new KodaError('integrations.scope_missing');
      return {
        text: (await c.send(base + 'captions/' + a.captionId + '?tfmt=vtt')).bytes.toString('utf8'),
      };
    },
  ),
};

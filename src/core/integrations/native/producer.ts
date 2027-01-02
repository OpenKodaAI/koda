import * as z from 'zod';
import { identifier, label } from './identity';
import { operation, slug } from './operation';
import { post } from './request';
import { parse } from './identity';
import { extra, page } from './validation';

const token = z.string().min(1).max(2048).optional();
const meeting = z.object({
  id: identifier,
  topic: label.optional(),
  start_time: extra(label),
  duration: extra(z.int()),
  join_url: extra(page),
  share_url: extra(page),
});
function zoomList(kind: 'meetings' | 'recordings') {
  return operation(
    z.strictObject({ user: slug, next_page_token: token }),
    z.object({ meetings: z.array(meeting), next_page_token: z.string().max(2048).optional() }),
    async (c, a) => {
      const query = a.next_page_token
        ? '?' + new URLSearchParams({ next_page_token: a.next_page_token })
        : '';
      return (await c.json('/v2/users/' + a.user + '/' + kind + query)).data;
    },
  );
}
const meetingId = z.string().regex(/^[0-9]{1,20}$/);
const changes = {
  topic: label,
  start_time: z.iso.datetime(),
  duration: z.int().min(1).max(1440),
  invitees: z.array(z.email()).max(100).optional(),
};
const create = z.strictObject({ ...changes, user: slug });
function payload({ topic, start_time, duration, invitees }: z.infer<typeof create>) {
  return {
    topic,
    start_time,
    duration,
    type: 2,
    settings: invitees ? { meeting_invitees: invitees.map((email) => ({ email })) } : undefined,
  };
}
export const zoomTools = {
  get_meeting: operation(
    z.strictObject({ meetingId }),
    meeting,
    async (c, a) => (await c.json('/v2/meetings/' + a.meetingId)).data,
  ),
  get_transcript: operation(
    z.strictObject({ meetingId }),
    z.object({ text: z.string() }),
    async (c, a) => {
      const { download_url } = parse(
        z.object({ download_url: z.url() }),
        (await c.json('/v2/meetings/' + a.meetingId + '/transcript')).data,
      );
      return { text: (await c.download(download_url)).toString('utf8') };
    },
  ),
  create_meeting: operation(
    create,
    meeting,
    async (c, a) => (await c.json('/v2/users/' + a.user + '/meetings', post(payload(a)))).data,
    (d) => d.id,
  ),
  update_meeting: operation(
    z.strictObject({ ...changes, meetingId }),
    z.strictObject({}),
    async (c, a) =>
      (await c.json('/v2/meetings/' + a.meetingId, post(payload({ ...a, user: 'me' }), 'PATCH')))
        .data,
  ),

  list_meetings: zoomList('meetings'),
  list_recordings: zoomList('recordings'),
};

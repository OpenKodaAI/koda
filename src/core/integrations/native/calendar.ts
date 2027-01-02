import * as z from 'zod';
import { label } from './identity';
import { extra, page, words } from './validation';
import { operation, slug } from './operation';
import { post } from './request';
const base = '/calendar/v3/';
const calendar = label.refine((s) => s !== '.' && s !== '..' && !s.includes('/'));
const dates = { timeMin: z.iso.datetime(), timeMax: z.iso.datetime() };
function ordered(a: { timeMin: string; timeMax: string }) {
  return Date.parse(a.timeMin) < Date.parse(a.timeMax);
}
const token = z.string().min(1).max(2048).optional();
const event = z.object({
  id: label,
  status: label,
  summary: label.optional(),
  updated: label.optional(),
  start: z.object({ dateTime: label.optional(), date: label.optional() }).optional(),
  end: z.object({ dateTime: label.optional(), date: label.optional() }).optional(),
  description: extra(words),
  location: extra(words),
  htmlLink: extra(page),
  hangoutLink: extra(page),
  organizer: extra(z.object({ email: extra(label), displayName: extra(label) })),
  attendees: extra(
    z.array(
      z.object({ email: extra(label), displayName: extra(label), responseStatus: extra(label) }),
    ),
  ),
});
const inputs = {
  calendar,
  summary: label,
  ...dates,
  attendees: z.array(z.email()).max(100).optional(),
};
const edit = z.strictObject(inputs).refine(ordered);
function events(id: string) {
  return base + 'calendars/' + encodeURIComponent(id) + '/events';
}
function payload(a: z.infer<typeof edit>) {
  return {
    summary: a.summary,
    start: { dateTime: a.timeMin },
    end: { dateTime: a.timeMax },
    attendees: a.attendees?.map((email) => ({ email })),
  };
}
const busy = z.object({ start: label, end: label });
export const calendarTools = {
  list_calendars: operation(
    z.strictObject({ pageToken: token }),
    z.object({
      items: z.array(z.object({ id: label, summary: label, accessRole: label })),
      nextPageToken: token,
    }),
    async (c, a) =>
      (
        await c.json(
          base +
            'users/me/calendarList' +
            (a.pageToken ? '?pageToken=' + encodeURIComponent(a.pageToken) : ''),
        )
      ).data,
  ),
  list_events: operation(
    z.strictObject({ calendar, ...dates, pageToken: token }).refine(ordered),
    z.object({ items: z.array(event), nextPageToken: token }),
    async (c, a) => {
      const query = new URLSearchParams({
        timeMin: a.timeMin,
        timeMax: a.timeMax,
        ...(a.pageToken ? { pageToken: a.pageToken } : {}),
      });
      return (await c.json(events(a.calendar) + '?' + query)).data;
    },
  ),
  free_busy: operation(
    z.strictObject({ ...dates, calendars: z.array(calendar).min(1).max(50) }).refine(ordered),
    z.object({
      calendars: z.record(
        label,
        z.object({ busy: z.array(busy), errors: z.array(z.object({ reason: label })).optional() }),
      ),
    }),
    async (c, a) =>
      (
        await c.json(
          base + 'freeBusy',
          post({
            timeMin: a.timeMin,
            timeMax: a.timeMax,
            items: a.calendars.map((id) => ({ id })),
          }),
        )
      ).data,
  ),
  create_event: operation(
    edit,
    event,
    async (c, a) => (await c.json(events(a.calendar) + '?sendUpdates=all', post(payload(a)))).data,
    (d) => d.id,
  ),
  update_event: operation(
    z.strictObject({ ...inputs, eventId: slug }).refine(ordered),
    event,
    async (c, a) =>
      (
        await c.json(
          events(a.calendar) + '/' + a.eventId + '?sendUpdates=all',
          post(payload(a), 'PATCH'),
        )
      ).data,
  ),
  delete_event: operation(
    z.strictObject({ calendar, eventId: slug }),
    z.strictObject({}),
    async (c, a) =>
      (
        await c.json(events(a.calendar) + '/' + a.eventId + '?sendUpdates=none', {
          method: 'DELETE',
        })
      ).data,
  ),
};

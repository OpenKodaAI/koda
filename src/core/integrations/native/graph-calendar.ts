import * as z from 'zod';
import {
  addresses,
  flag,
  instant,
  link,
  outlookId,
  paged,
  pageToken,
  person,
  query,
  recipients,
  text,
} from './graph-shape';
import { extra, label } from './validation';
import { message, operation } from './operation';
import { outlook } from './outlook';
import { post } from './request';

/** Graph writes a time without its zone. In UTC, which Koda asks for, a `Z` says the same thing. */
const moment = extra(
  z
    .object({ dateTime: z.string().max(64), timeZone: z.string().max(128) })
    .transform(({ dateTime, timeZone }) => ({
      dateTime: timeZone === 'UTC' ? dateTime.slice(0, 19) + 'Z' : dateTime,
      timeZone,
    })),
);
const answer = extra(z.object({ response: text }).transform((status) => status.response));
const attendee = z
  .object({ emailAddress: z.object({ name: text, address: text }), status: answer, type: text })
  .transform(({ emailAddress, status, type }) => ({ ...emailAddress, type, response: status }));
const fields = {
  id: outlookId,
  subject: text,
  bodyPreview: text,
  start: moment,
  end: moment,
  isAllDay: flag,
  isCancelled: flag,
  isOrganizer: flag,
  location: extra(z.object({ displayName: text }).transform((place) => place.displayName)),
  onlineMeeting: extra(z.object({ joinUrl: link }).transform((meeting) => meeting.joinUrl)),
  organizer: person,
  attendees: extra(z.array(attendee).max(1000)),
  responseStatus: answer,
  webLink: link,
  hasAttachments: flag,
  lastModifiedDateTime: instant,
};
const event = z.object(fields).transform(({ onlineMeeting, responseStatus, ...rest }) => ({
  ...rest,
  joinUrl: onlineMeeting,
  response: responseStatus,
}));
// Graph refuses `lastModifiedDateTime` in `$select` here.
const select = Object.keys(fields)
  .filter((name) => name !== 'lastModifiedDateTime')
  .join(',');

const time = z.iso.datetime({ offset: true });
const ordered = (a: { start?: string | undefined; end?: string | undefined }) =>
  a.start === undefined || a.end === undefined
    ? a.start === a.end
    : Date.parse(a.start) < Date.parse(a.end);
const utc = (value: string) => ({
  dateTime: new Date(value).toISOString().slice(0, -1),
  timeZone: 'UTC',
});
const details = { attendees: addresses.optional(), location: label.optional() };
interface Details {
  subject?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
  attendees?: string[] | undefined;
  location?: string | undefined;
}
const payload = (a: Details) => ({
  ...(a.subject === undefined ? {} : { subject: a.subject }),
  ...(a.start === undefined ? {} : { start: utc(a.start) }),
  ...(a.end === undefined ? {} : { end: utc(a.end) }),
  ...(a.location === undefined ? {} : { location: { displayName: a.location } }),
  ...(a.attendees === undefined
    ? {}
    : { attendees: recipients(a.attendees).map((one) => ({ ...one, type: 'required' })) }),
});
const at = (eventId: string) => '/events/' + encodeURIComponent(eventId);
const nothing = z.strictObject({});
const answers = { accept: 'accept', tentative: 'tentativelyAccept', decline: 'decline' } as const;

export const graphCalendarTools = {
  list_events: operation(
    z.strictObject({ start: time, end: time, pageToken }).refine(ordered),
    paged(event),
    (c, a) =>
      outlook(
        c,
        '/calendarView' +
          query(
            {
              startDateTime: a.start,
              endDateTime: a.end,
              $select: select,
              $orderby: 'start/dateTime',
              $top: '50',
            },
            a.pageToken,
          ),
      ),
  ),
  create_event: operation(
    z
      .strictObject({
        subject: label,
        start: time,
        end: time,
        ...details,
        body: message.optional(),
        onlineMeeting: z.boolean().default(false),
      })
      .refine(ordered),
    event,
    (c, a) =>
      outlook(
        c,
        '/events',
        post({
          ...payload(a),
          ...(a.body === undefined ? {} : { body: { contentType: 'text', content: a.body } }),
          ...(a.onlineMeeting ? { isOnlineMeeting: true } : {}),
        }),
      ),
    (d) => d.id,
  ),
  update_event: operation(
    z
      .strictObject({
        eventId: outlookId,
        subject: label.optional(),
        start: time.optional(),
        end: time.optional(),
        ...details,
      })
      .refine(ordered)
      .refine(({ eventId: _, ...change }) => Object.keys(change).length > 0),
    event,
    (c, a) => outlook(c, at(a.eventId), post(payload(a), 'PATCH')),
  ),
  respond_event: operation(
    z.strictObject({
      eventId: outlookId,
      response: z.enum(['accept', 'tentative', 'decline']),
      comment: message.optional(),
    }),
    nothing,
    (c, a) =>
      outlook(
        c,
        at(a.eventId) + '/' + answers[a.response],
        post({ sendResponse: true, ...(a.comment === undefined ? {} : { comment: a.comment }) }),
      ),
  ),
  cancel_event: operation(
    z.strictObject({ eventId: outlookId, comment: message.optional() }),
    nothing,
    (c, a) =>
      outlook(
        c,
        at(a.eventId) + '/cancel',
        post(a.comment === undefined ? {} : { comment: a.comment }),
      ),
  ),
  delete_event: operation(z.strictObject({ eventId: outlookId }), nothing, (c, a) =>
    outlook(c, at(a.eventId), { method: 'DELETE' }),
  ),
};

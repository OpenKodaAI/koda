import { expect, it } from 'vitest';
import { fixture, github } from './fixture';

const me = 'https://graph.microsoft.com/v1.0/me';
const ctx = { ...github, integrationId: 'microsoft' };
const ada = { name: 'Ada', address: 'ada@contoso.com' };
const event = {
  id: 'e1',
  subject: 'Review',
  bodyPreview: 'Agenda',
  start: { dateTime: '2027-01-04T13:00:00.0000000', timeZone: 'UTC' },
  end: { dateTime: '2027-01-04T14:00:00.0000000', timeZone: 'UTC' },
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  location: { displayName: 'Room 1', locationType: 'default' },
  onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/1' },
  organizer: { emailAddress: ada },
  attendees: [{ type: 'required', status: { response: 'accepted', time: 'x' }, emailAddress: ada }],
  responseStatus: { response: 'notResponded' },
  webLink: 'https://outlook.office365.com/owa/?itemid=e1',
  hasAttachments: false,
};
const shown = {
  id: 'e1',
  subject: 'Review',
  bodyPreview: 'Agenda',
  start: { dateTime: '2027-01-04T13:00:00Z', timeZone: 'UTC' },
  end: { dateTime: '2027-01-04T14:00:00Z', timeZone: 'UTC' },
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  location: 'Room 1',
  joinUrl: 'https://teams.microsoft.com/l/meetup-join/1',
  organizer: ada,
  attendees: [{ ...ada, type: 'required', response: 'accepted' }],
  response: 'notResponded',
  webLink: 'https://outlook.office365.com/owa/?itemid=e1',
  hasAttachments: false,
};
const start = '2027-01-04T10:00:00-03:00';
const end = '2027-01-04T11:00:00-03:00';

it('L16 AC 27: lists the events of a range, in UTC and with what a card shows', async () => {
  const { native, requests } = fixture([
    Response.json({ value: [event], '@odata.nextLink': me + '/calendarView?$skip=50' }),
  ]);
  expect((await native.execute(ctx, 'list_events', { start, end })).data).toEqual({
    items: [shown],
    nextPageToken: '$skip=50',
  });
  const url = new URL(requests[0]?.url ?? '');
  expect(url.pathname).toBe('/v1.0/me/calendarView');
  expect(url.searchParams.get('startDateTime')).toBe(start);
  expect(url.searchParams.get('endDateTime')).toBe(end);
  expect(url.searchParams.get('$select')).not.toContain('lastModifiedDateTime');
  expect(requests[0]?.headers.get('prefer')).toContain('outlook.timezone="UTC"');
});
it('L16 AC 27: creates an event with its guests and a link to meet', async () => {
  const { native, requests } = fixture([Response.json(event, { status: 201 })]);
  const args = {
    ...{ subject: 'Review', start, end, attendees: ['ada@contoso.com'] },
    ...{ location: 'Room 1', body: 'Agenda', onlineMeeting: true },
  };
  expect(await native.execute(ctx, 'create_event', args)).toEqual({
    data: shown,
    vendorItemId: 'e1',
  });
  expect(await requests[0]?.json()).toEqual({
    subject: 'Review',
    start: { dateTime: '2027-01-04T13:00:00.000', timeZone: 'UTC' },
    end: { dateTime: '2027-01-04T14:00:00.000', timeZone: 'UTC' },
    location: { displayName: 'Room 1' },
    attendees: [{ emailAddress: { address: 'ada@contoso.com' }, type: 'required' }],
    body: { contentType: 'text', content: 'Agenda' },
    isOnlineMeeting: true,
  });
});
it('L16 AC 27: changes only what the call names', async () => {
  const { native, requests } = fixture([Response.json(event)]);
  await native.execute(ctx, 'update_event', { eventId: 'e1', subject: 'Review 2' });
  expect(requests[0]?.method).toBe('PATCH');
  expect(requests[0]?.url).toBe(me + '/events/e1');
  expect(await requests[0]?.json()).toEqual({ subject: 'Review 2' });
});
it.each([
  ['create_event', { subject: 'a', start: end, end: start }],
  ['update_event', { eventId: 'e1' }],
  ['update_event', { eventId: 'e1', start }],
  ['list_events', { start: end, end: start }],
  ['respond_event', { eventId: 'e1', response: 'maybe' }],
])('L16 AC 27: %s refuses %j before a request', async (name, args) => {
  const { native, requests } = fixture([]);
  await expect(native.execute(ctx, name, args)).rejects.toMatchObject({
    code: 'tool.invalid_input',
  });
  expect(requests).toHaveLength(0);
});
it.each([
  ['respond_event', { response: 'accept' }, 'POST', '/accept', { sendResponse: true }],
  [
    'respond_event',
    { response: 'tentative', comment: 'Maybe late' },
    'POST',
    '/tentativelyAccept',
    { sendResponse: true, comment: 'Maybe late' },
  ],
  ['respond_event', { response: 'decline' }, 'POST', '/decline', { sendResponse: true }],
  ['cancel_event', { comment: 'Moved' }, 'POST', '/cancel', { comment: 'Moved' }],
  ['delete_event', {}, 'DELETE', '', undefined],
])('L16 AC 27: %s with %j', async (name, args, method, path, body) => {
  const { native, requests } = fixture([new Response(null, { status: body ? 202 : 204 })]);
  const { data } = await native.execute(ctx, name, { eventId: 'e1', ...args });
  expect(data).toEqual({});
  expect(requests[0]?.method).toBe(method);
  expect(requests[0]?.url).toBe(me + '/events/e1' + path);
  if (body) expect(await requests[0]?.json()).toEqual(body);
});

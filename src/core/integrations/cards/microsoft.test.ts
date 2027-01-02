import { ServiceBlockSchema } from '@koda/contracts/entities/service-card';
import { expect, it } from 'vitest';
import { actionsFor, buildCard, planAction, type CardInput } from './index';

const all = () => true;
function items(tool: string, value: unknown, args: CardInput['args'] = {}) {
  const call = { integrationId: 'microsoft', accountId: 'acc_1', toolCallId: 'stp_1' };
  const built = buildCard({ ...call, tool, args, value });
  expect(ServiceBlockSchema.safeParse(built).error).toBeUndefined();
  return built?.items ?? [];
}
const ada = { name: 'Ada', address: 'ada@contoso.com' };
const mail = {
  ...{ id: 'm1', subject: 'Plano', from: ada, to: [{ name: 'Bia', address: 'bia@contoso.com' }] },
  ...{ receivedDateTime: '2027-01-02T10:00:00Z', isRead: false, isDraft: false },
  ...{ bodyPreview: 'Segue o plano.', webLink: 'https://outlook.office365.com/owa/?ItemID=m1' },
};

it('L08 AC 47: a mail of Outlook can be answered and archived', () => {
  const [item] = items('search_messages', { items: [mail] });
  expect(item).toMatchObject({
    ...{ kind: 'message', ref: 'm1', title: 'Plano', text: 'Segue o plano.', unread: true },
    people: [
      { name: 'Ada', role: 'from' },
      { name: 'Bia', role: 'to' },
    ],
    url: 'https://outlook.office365.com/owa/?ItemID=m1',
  });
  expect(actionsFor('microsoft', item!, all)).toEqual(['reply', 'archive']);
  expect(planAction('microsoft', item!, 'reply', 'Obrigado!', all)).toMatchObject({
    tool: 'reply',
    args: { messageId: 'm1', to: ['ada@contoso.com'], body: 'Obrigado!' },
  });
  const [draft] = items('search_messages', { items: [{ ...mail, isDraft: true }] });
  expect(actionsFor('microsoft', draft!, all)).toEqual([]);
});

it('L08 AC 47: a draft goes out as it was written', () => {
  const letter = { to: ['ada@contoso.com'], cc: ['bia@contoso.com'], subject: 'Plano', body: 'Oi' };
  const [draft] = items('create_draft', { ...mail, isDraft: true }, letter);
  expect(actionsFor('microsoft', draft!, all)).toEqual(['send']);
  expect(planAction('microsoft', draft!, 'send', undefined, all)).toMatchObject({
    tool: 'send_draft',
    args: { draftId: 'm1', ...letter },
  });
});

const event = {
  ...{ id: 'e1', subject: 'Revisão', organizer: ada, attendees: [{ ...ada, type: 'required' }] },
  start: { dateTime: '2027-01-04T13:00:00Z', timeZone: 'UTC' },
  end: { dateTime: '2027-01-04T14:00:00Z', timeZone: 'UTC' },
  ...{ isAllDay: false, isOrganizer: false, response: 'notResponded', location: 'Sala 1' },
  joinUrl: 'https://teams.microsoft.com/l/meetup-join/1',
};

it("L08 AC 47: an invitation is answered, an event of one's own is cancelled or deleted", () => {
  const [asked] = items('list_events', { items: [event] });
  expect(asked).toMatchObject({
    ...{ at: '2027-01-04T13:00:00.000Z', until: '2027-01-04T14:00:00.000Z', location: 'Sala 1' },
    joinUrl: event.joinUrl,
    people: [
      { name: 'Ada', role: 'owner' },
      { name: 'Ada', role: 'attendee' },
    ],
  });
  expect(actionsFor('microsoft', asked!, all)).toEqual(['accept', 'decline', 'delete']);
  expect(planAction('microsoft', asked!, 'accept', undefined, all)).toMatchObject({
    tool: 'respond_event',
    args: { eventId: 'e1', response: 'accept' },
  });
  const offered = (change: object) =>
    actionsFor('microsoft', items('list_events', { items: [{ ...event, ...change }] })[0]!, all);
  expect(offered({ response: 'accepted' })).toEqual(['decline', 'delete']);
  expect(offered({ isOrganizer: true })).toEqual(['cancel']);
  expect(offered({ isOrganizer: true, attendees: [] })).toEqual(['delete']);
});

it('L08 AC 47: a whole day ends on its last day and not at the midnight after it', () => {
  const day = (start: string, end: string) => ({
    ...{ ...event, id: end, isAllDay: true },
    start: { dateTime: start + 'T00:00:00Z' },
    end: { dateTime: end + 'T00:00:00Z' },
  });
  const [one, three] = items('list_events', {
    items: [day('2027-01-06', '2027-01-07'), day('2027-01-06', '2027-01-09')],
  });
  expect(one).toMatchObject({ allDay: true, at: '2027-01-06T00:00:00.000Z' });
  expect(one?.until).toBeUndefined();
  expect(three?.until).toBe('2027-01-08T00:00:00.000Z');
});

it('L08 AC 47: a chat of Teams is answered in the same chat', () => {
  const said = { createdDateTime: '2027-01-02T10:00:00Z', from: { id: 'u1', name: 'Ada' } };
  const [chat] = items('list_chats', {
    items: [
      { id: '19:a@thread.v2', topic: 'Site', unread: true, lastMessage: { ...said, text: 'Oi' } },
    ],
  });
  expect(chat).toMatchObject({ title: 'Site', text: 'Oi', unread: true });
  const [line] = items(
    'read_chat',
    { items: [{ id: '1', ...said, text: 'Pode revisar?' }] },
    { chatId: '19:a@thread.v2' },
  );
  expect(line).toMatchObject({ title: 'Pode revisar?', people: [{ name: 'Ada', role: 'from' }] });
  for (const item of [chat, line])
    expect(planAction('microsoft', item!, 'reply', 'Sim', all)).toMatchObject({
      tool: 'send_chat_message',
      args: { chatId: '19:a@thread.v2', text: 'Sim' },
    });
});

it('L08 AC 47: a file is shared in its drive, and the library of a site is left alone', () => {
  const file = { drive: 'd1', item: 'f1', name: 'plano.docx', kind: 'file', size: 12 };
  const [found] = items('search', { items: [file], more: false });
  expect(found).toMatchObject({ kind: 'file', ref: 'f1', title: 'plano.docx', sizeBytes: 12 });
  const share = planAction('microsoft', found!, 'share', undefined, all);
  expect(share).toMatchObject({
    tool: 'create_sharing_link',
    args: { drive: 'd1', item: 'f1' },
  });
  const webUrl = 'https://contoso.sharepoint.com/:w:/s/1';
  expect(share?.after({ id: 'x', link: { webUrl } })).toEqual({ url: webUrl });
  const [library] = items('list_site_folder', [
    { ...file, kind: 'drive', item: 'root', name: 'Documents', size: undefined },
  ]);
  expect(library).toMatchObject({ folder: true });
  expect(actionsFor('microsoft', library!, all)).toEqual([]);
});

import type { ActionRule, CardRule, ServiceCards } from '../ports';

/** Outlook, Teams, OneDrive and SharePoint, as the connector answers (L16 §5.12). */

const mail = {
  kind: 'message',
  paths: {
    text: ['text', 'bodyPreview'],
  },
  data: { replyTo: ['from.address'], draft: ['isDraft'] },
} as const satisfies CardRule;

const event = {
  kind: 'event',
  paths: {
    at: ['start.dateTime'],
    until: ['end.dateTime'],
  },
  data: { mine: ['isOrganizer'], guests: ['attendees.length'], response: ['response'] },
} as const satisfies CardRule;

const said = {
  kind: 'message',
  data: { chat: ['args.chatId'] },
} as const satisfies CardRule;

const file = {
  kind: 'file',
  paths: { ref: ['item'] },
  data: { drive: ['drive'] },
} as const satisfies CardRule;

const addresses = (value: string | undefined) =>
  value ? (JSON.parse(value) as string[]) : undefined;
const receivers = (data: Readonly<Record<string, string>>) => ({
  to: addresses(data['to']),
  ...(data['cc'] ? { cc: addresses(data['cc']) } : {}),
  ...(data['bcc'] ? { bcc: addresses(data['bcc']) } : {}),
});

/** The person is asked to an event of somebody else. */
const answer = (action: 'accept' | 'decline', given: string): ActionRule => ({
  action,
  tool: 'respond_event',
  args: ({ ref, data }) =>
    data['mine'] === 'false' && data['response'] !== given
      ? { eventId: ref, response: action }
      : null,
});
/** Guests hear of a cancelled event. Deleting one tells them nothing. */
const hasGuests = (data: Readonly<Record<string, string>>) =>
  data['mine'] === 'true' && Number(data['guests'] ?? 0) > 0;

/** The library of a site is the root of its drive: nobody shares or deletes that from here. */
const inDrive = (ref: string, data: Readonly<Record<string, string>>) =>
  data['drive'] && ref !== 'root' ? { drive: data['drive'], item: ref } : null;
const shared = (value: unknown) => {
  const url = (value as { link?: { webUrl?: unknown } } | null)?.link?.webUrl;
  return typeof url === 'string' ? { url } : {};
};

export const microsoft: ServiceCards = {
  tools: {
    search_messages: mail,
    read_message: mail,
    create_draft: {
      ...mail,
      outcome: 'created',
      data: { to: ['args.to'], cc: ['args.cc'], bcc: ['args.bcc'], body: ['args.body'] },
    },
    archive_message: { ...mail, outcome: 'changed', data: {} },
    move_message: { ...mail, outcome: 'changed' },
    send_draft: { ...mail, outcome: 'sent', data: {} },
    reply: { ...mail, outcome: 'sent', data: {} },
    list_events: event,
    create_event: { ...event, outcome: 'created' },
    update_event: { ...event, outcome: 'changed' },
    list_chats: {
      kind: 'message',
      paths: {
        text: ['lastMessage.text'],
        from: ['lastMessage.from'],
        at: ['lastUpdatedDateTime'],
      },
      data: { chat: ['id'] },
      named: 'Teams',
    },
    read_chat: { ...said, named: 'Teams' },
    send_chat_message: { ...said, outcome: 'sent', data: {} },
    search: file,
    list_drive_folder: file,
    list_site_folder: file,
    upload: {
      kind: 'file',
      outcome: 'created',
      args: { mime: ['contentType'] },
      data: { drive: ['args.drive'] },
    },
  },
  actions: {
    message: [
      {
        action: 'reply',
        tool: 'reply',
        args: ({ ref, data }, body) =>
          data['replyTo'] && data['draft'] !== 'true'
            ? { messageId: ref, to: [data['replyTo']], body }
            : null,
      },
      {
        action: 'reply',
        tool: 'send_chat_message',
        args: ({ data }, text) => (data['chat'] ? { chatId: data['chat'], text } : null),
      },
      {
        action: 'send',
        tool: 'send_draft',
        args: ({ ref, title, data }) =>
          data['to'] && data['body']
            ? { draftId: ref, ...receivers(data), subject: title, body: data['body'] }
            : null,
      },
      {
        action: 'archive',
        tool: 'archive_message',
        args: ({ ref, data }) =>
          data['replyTo'] && data['draft'] !== 'true' ? { messageId: ref } : null,
      },
    ],
    event: [
      answer('accept', 'accepted'),
      answer('decline', 'declined'),
      {
        action: 'cancel',
        tool: 'cancel_event',
        args: ({ ref, data }) => (hasGuests(data) ? { eventId: ref } : null),
      },
      {
        action: 'delete',
        tool: 'delete_event',
        args: ({ ref, data }) => (hasGuests(data) ? null : { eventId: ref }),
      },
    ],
    file: [
      {
        action: 'share',
        tool: 'create_sharing_link',
        args: ({ ref, data }) => inDrive(ref, data),
        after: shared,
      },
      { action: 'delete', tool: 'delete', args: ({ ref, data }) => inDrive(ref, data) },
    ],
  },
};

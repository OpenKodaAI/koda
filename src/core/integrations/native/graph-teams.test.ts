import { expect, it } from 'vitest';
import { fixture, github } from './fixture';

const root = 'https://graph.microsoft.com/v1.0';
const ctx = { ...github, integrationId: 'microsoft' };
const chatId = '19:a_b@thread.v2';
const at = root + '/chats/19%3Aa_b%40thread.v2/messages';
const ada = { user: { id: 'u1', displayName: 'Ada' } };
const shownAda = { id: 'u1', name: 'Ada' };

it('L16 AC 27: lists chats with their people, the last message and whether it was read', async () => {
  const chat = {
    ...{ id: chatId, topic: null, chatType: 'oneOnOne', webUrl: 'https://teams.microsoft.com/l/1' },
    lastUpdatedDateTime: '2027-01-02T09:00:00Z',
    members: [{ displayName: 'Ada', email: 'ada@contoso.com' }],
    lastMessagePreview: {
      createdDateTime: '2027-01-02T09:00:00Z',
      ...{ from: ada, body: { contentType: 'html', content: '<p>Done &amp; sent</p>' } },
    },
    viewpoint: { lastMessageReadDateTime: '2027-01-02T08:00:00Z' },
  };
  const { native, requests } = fixture([
    Response.json({ value: [chat], '@odata.nextLink': root + '/me/chats?$skiptoken=next' }),
  ]);
  expect((await native.execute(ctx, 'list_chats', {})).data).toEqual({
    items: [
      {
        ...{ id: chatId, chatType: 'oneOnOne', webUrl: 'https://teams.microsoft.com/l/1' },
        lastUpdatedDateTime: '2027-01-02T09:00:00Z',
        members: [{ name: 'Ada', address: 'ada@contoso.com' }],
        lastMessage: {
          createdDateTime: '2027-01-02T09:00:00Z',
          from: shownAda,
          text: 'Done & sent',
        },
        unread: true,
      },
    ],
    nextPageToken: '$skiptoken=next',
  });
  expect(new URL(requests[0]?.url ?? '').searchParams.get('$expand')).toBe(
    'members,lastMessagePreview',
  );
});
it('L16 AC 27: reads the words of a chat and leaves out notices and removed messages', async () => {
  const said = (id: string, content: string, more: object = {}) => ({
    ...{ id, messageType: 'message', createdDateTime: '2027-01-02T09:00:00Z', from: ada },
    ...{ body: { contentType: 'html', content }, webUrl: null, deletedDateTime: null, ...more },
  });
  const sheet = { name: 'Plan.xlsx', contentUrl: 'https://contoso.sharepoint.com/Plan.xlsx' };
  const html =
    '<div>Hi <at id="0">Bob</at>,<br>1 &lt; 2 <emoji id="x" alt="👍"></emoji> &#39;ok&#39; &copy;</div>';
  const { native, requests } = fixture([
    Response.json({
      value: [
        said('1', html, { attachments: [sheet] }),
        said('2', '', { messageType: 'systemEventMessage' }),
        said('3', '', { deletedDateTime: '2027-01-02T10:00:00Z' }),
      ],
    }),
  ]);
  expect((await native.execute(ctx, 'read_chat', { chatId })).data).toEqual({
    items: [
      {
        ...{ id: '1', createdDateTime: '2027-01-02T09:00:00Z', from: shownAda },
        attachments: [{ name: 'Plan.xlsx', webUrl: sheet.contentUrl }],
        text: "Hi Bob,\n1 < 2 👍 'ok' &copy;",
      },
    ],
  });
  expect(requests[0]?.url).toBe(at + '?$top=30');
});
it('L16 AC 27: sends words as words, so that no HTML of the model reaches a chat', async () => {
  const { native, requests } = fixture([
    Response.json(
      { id: '9', body: { contentType: 'text', content: '<b>Hi</b>' }, from: ada },
      { status: 201 },
    ),
  ]);
  const { data } = await native.execute(ctx, 'send_chat_message', { chatId, text: '<b>Hi</b>' });
  expect(data).toEqual({ id: '9', from: shownAda, text: '<b>Hi</b>' });
  expect(requests[0]?.url).toBe(at);
  expect(await requests[0]?.json()).toEqual({
    body: { contentType: 'text', content: '<b>Hi</b>' },
  });
});
it('L16 AC 27: a chat id is one segment of the address', async () => {
  const { native, requests } = fixture([]);
  for (const id of ['19:a/../../me', 'a', '19:a b'])
    await expect(native.execute(ctx, 'read_chat', { chatId: id })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    });
  expect(requests).toHaveLength(0);
});

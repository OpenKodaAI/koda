import { expect, it, vi } from 'vitest';
import { fixture, github } from './fixture';

const me = 'https://graph.microsoft.com/v1.0/me';
const ada = { name: 'Ada', address: 'ada@contoso.com' };
const bob = { name: 'Bob', address: 'bob@contoso.com' };
const message = {
  id: 'AAk+1/a=',
  subject: 'Plan',
  from: { emailAddress: ada },
  toRecipients: [{ emailAddress: bob }],
  ccRecipients: [],
  receivedDateTime: '2027-01-01T10:00:00Z',
  isRead: false,
  isDraft: false,
  hasAttachments: false,
  bodyPreview: 'See the plan',
  webLink: 'https://outlook.office365.com/owa/?ItemID=1',
  conversationId: 'c1',
};
const shown = {
  id: 'AAk+1/a=',
  subject: 'Plan',
  from: ada,
  to: [bob],
  cc: [],
  receivedDateTime: '2027-01-01T10:00:00Z',
  isRead: false,
  isDraft: false,
  hasAttachments: false,
  bodyPreview: 'See the plan',
  webLink: 'https://outlook.office365.com/owa/?ItemID=1',
  conversationId: 'c1',
};
const at = me + '/messages/AAk%2B1%2Fa%3D';
function outlook(replies: Response[], store?: () => Promise<string>) {
  const made = fixture(replies);
  const ctx = {
    ...{ ...github, integrationId: 'microsoft' },
    ...(store ? { storeBlob: store } : {}),
  };
  const run = async (name: string, args: object) =>
    (await made.native.execute(ctx, name, args)).data;
  return { ...made, run };
}
const accepted = () => new Response(null, { status: 202 });
const letter = { to: ['bob@contoso.com'], subject: 'Plan', body: 'Here it is.' };

it('L16 AC 27: lists the inbox, and the next page by its mark and never by the link', async () => {
  const next = me + '/mailFolders/inbox/messages?$select=id&$skip=25';
  const { run, requests } = outlook([
    Response.json({ value: [message], '@odata.nextLink': next }),
    Response.json({ value: [], '@odata.nextLink': 'https://example.com/?$skiptoken=a%26b' }),
  ]);
  expect(await run('search_messages', {})).toEqual({ items: [shown], nextPageToken: '$skip=25' });
  expect(await run('search_messages', { pageToken: '$skip=25' })).toEqual({
    items: [],
    nextPageToken: '$skiptoken=a%26b',
  });
  const [first, second] = requests.map(({ url }) => new URL(url));
  expect(first?.origin + (first?.pathname ?? '')).toBe(me + '/mailFolders/inbox/messages');
  expect(first?.searchParams.get('$orderby')).toBe('receivedDateTime desc');
  expect(first?.searchParams.get('$select')).toContain('hasAttachments');
  expect(second?.searchParams.get('$skip')).toBe('25');
  expect(second?.host).toBe('graph.microsoft.com');
  expect(requests[0]?.headers.get('prefer')).toContain('IdType="ImmutableId"');
});
it('L16 AC 27: searches the whole mailbox with the words of a person as one phrase', async () => {
  const { run, requests } = outlook([Response.json({ value: [] }), Response.json({ value: [] })]);
  await run('search_messages', { query: 'from:ada "the plan"' });
  await run('search_messages', { query: 'plan', folderId: 'archive' });
  const url = new URL(requests[0]?.url ?? '');
  expect(url.pathname).toBe('/v1.0/me/messages');
  expect(url.searchParams.get('$search')).toBe('"from:ada \\"the plan\\""');
  expect(url.searchParams.has('$orderby')).toBe(false);
  expect(new URL(requests[1]?.url ?? '').pathname).toBe('/v1.0/me/mailFolders/archive/messages');
});
it('L16 AC 27: goes on without a fact that Outlook leaves out or sends wrongly', async () => {
  const bare = { id: 'a', subject: '', from: null, webLink: 'javascript:alert(1)', isRead: 'no' };
  const { run } = outlook([Response.json({ value: [bare] })]);
  expect(await run('search_messages', {})).toEqual({ items: [{ id: 'a' }] });
});
it('L16 AC 27: reads a message, its files and the name of what cannot come along', async () => {
  const store = vi.fn(async () => 'blb_1');
  const plan = {
    '@odata.type': '#microsoft.graph.fileAttachment',
    ...{ id: 'f=', name: 'a/plan.pdf', contentType: 'application/pdf', size: 4, isInline: false },
  };
  const { run, requests } = outlook(
    [
      Response.json({
        ...{ ...message, hasAttachments: true },
        body: { contentType: 'text', content: 'See the plan below.' },
      }),
      Response.json({
        value: [
          plan,
          { ...plan, id: 'logo', name: 'logo.png', isInline: true },
          { '@odata.type': '#microsoft.graph.referenceAttachment', id: 'r', name: 'Sheet' },
          { ...plan, id: 'big', name: 'big.zip', size: 30_000_000 },
        ],
      }),
      new Response('%PDF'),
    ],
    store,
  );
  expect(await run('read_message', { messageId: message.id })).toEqual({
    ...{ ...shown, hasAttachments: true },
    text: 'See the plan below.',
    attachments: [
      { name: 'a_plan.pdf', mimeType: 'application/pdf', size: 4, blobId: 'blb_1' },
      { name: 'Sheet' },
      { name: 'big.zip', mimeType: 'application/pdf', size: 30_000_000 },
    ],
  });
  expect(requests.map(({ url }) => url.split('?')[0])).toEqual([
    at,
    at + '/attachments',
    at + '/attachments/f%3D/$value',
  ]);
  expect(store).toHaveBeenCalledTimes(1);
});
it('L16 AC 27: lists folders, drafts, archives and moves', async () => {
  const folder = { id: 'x', displayName: 'Inbox', unreadItemCount: 2, totalItemCount: 9 };
  const { run, requests } = outlook([
    Response.json({ value: [folder] }),
    Response.json({ ...message, isDraft: true }, { status: 201 }),
    Response.json(message, { status: 201 }),
    Response.json(message, { status: 201 }),
  ]);
  expect(await run('list_mail_folders', {})).toEqual({ items: [folder] });
  expect(await run('create_draft', { ...letter, cc: ['ada@contoso.com'] })).toMatchObject({
    ...{ id: message.id, isDraft: true },
  });
  await run('archive_message', { messageId: message.id });
  await run('move_message', { messageId: message.id, folderId: 'deleteditems' });
  expect(await requests[1]?.json()).toEqual({
    subject: 'Plan',
    body: { contentType: 'text', content: 'Here it is.' },
    toRecipients: [{ emailAddress: { address: 'bob@contoso.com' } }],
    ccRecipients: [{ emailAddress: { address: 'ada@contoso.com' } }],
    bccRecipients: [],
  });
  expect(requests[2]?.url).toBe(at + '/move');
  expect(await requests[2]?.json()).toEqual({ destinationId: 'archive' });
  expect(await requests[3]?.json()).toEqual({ destinationId: 'deleteditems' });
});
it('L16 AC 27: sends exactly the draft that the call describes', async () => {
  const draft = { ...message, isDraft: true };
  const { run, requests } = outlook([Response.json(draft), accepted()]);
  expect(await run('send_draft', { draftId: message.id, ...letter })).toEqual({
    ...{ id: message.id, subject: 'Plan', to: [bob], cc: [], conversationId: 'c1' },
  });
  expect(requests.map(({ method, url }) => method + ' ' + url)).toEqual([
    'PATCH ' + at,
    'POST ' + at + '/send',
  ]);
  expect(await requests[0]?.json()).toMatchObject({
    ...{ subject: 'Plan', ccRecipients: [], bccRecipients: [] },
  });
});
it.each([
  ['a message that is no draft', { isDraft: false }],
  ['files that the call does not name', { isDraft: true, hasAttachments: true }],
])('L16 AC 27: does not send %s', async (_, state) => {
  const { run, requests } = outlook([Response.json({ ...message, ...state })]);
  await expect(run('send_draft', { draftId: message.id, ...letter })).rejects.toMatchObject({
    code: 'tool.invalid_input',
  });
  expect(requests).toHaveLength(1);
});
it('L16 AC 27: a reply goes only to the people whom the call names', async () => {
  const { run, requests } = outlook([
    Response.json({ id: 'd1' }, { status: 201 }),
    Response.json({ ...message, id: 'd1', isDraft: true }),
    accepted(),
  ]);
  const args = { messageId: message.id, to: ['ada@contoso.com'], body: 'Thanks.' };
  expect(await run('reply', args)).toMatchObject({ id: 'd1' });
  expect(requests[0]?.url).toBe(at + '/createReply');
  expect(await requests[0]?.json()).toEqual({ comment: 'Thanks.' });
  expect(await requests[1]?.json()).toEqual({
    toRecipients: [{ emailAddress: { address: 'ada@contoso.com' } }],
    ccRecipients: [],
    bccRecipients: [],
  });
  expect(requests[2]?.url).toBe(me + '/messages/d1/send');
});

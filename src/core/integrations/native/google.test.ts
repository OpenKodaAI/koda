import * as z from 'zod';
import { it, expect } from 'vitest';
import { fixture, github } from './fixture';
const ctx = { ...github, integrationId: 'gmail' };
const mail = { to: ['a@example.org'], subject: 's', body: 'text' };
it('L16 AC 27 rejects injected headers and sends only the reviewed draft content', async () => {
  const { native, requests } = fixture([Response.json({ id: 'sent' })]);
  await expect(
    native.execute(ctx, 'reply', {
      ...mail,
      subject: 'a\r\nbcc:b@example.org',
      threadId: 'th',
      messageId: '<a@example.org>',
    }),
  ).rejects.toBeDefined();
  expect((await native.execute(ctx, 'send_draft', { ...mail, draftId: 'd' })).vendorItemId).toBe(
    'sent',
  );
  expect(requests).toHaveLength(1);
  const { id, message } = z
    .object({ id: z.string(), message: z.object({ raw: z.string() }) })
    .parse(await requests[0]?.json());
  expect(id).toBe('d');
  expect(Buffer.from(message.raw, 'base64url').toString()).toContain('To: a@example.org\r\n');
});
it('L16 AC 27 only delivers validated Gmail attachment bytes to session storage', async () => {
  const { native } = fixture([
    Response.json({
      id: 'm',
      payload: {
        mimeType: 'multipart/mixed',
        parts: [
          { mimeType: 'text/plain', body: { data: 'YQ' } },
          { mimeType: 'text/plain', filename: 'a.txt', body: { attachmentId: 'att', size: 1 } },
        ],
      },
    }),
    Response.json({ data: 'Yg' }),
  ]);
  const data = await native.execute(
    { ...ctx, storeBlob: async ({ bytes }) => Buffer.from(bytes).toString() },
    'read_message',
    { id: 'm' },
  );
  expect(data.data).toMatchObject({ text: 'a', attachments: [{ blobId: 'b', name: 'a.txt' }] });
});
it('L16 AC 27 public YouTube keys never dispatch caption or video writes', async () => {
  const { native, requests } = fixture([]);
  await expect(
    native.execute({ ...ctx, integrationId: 'youtube', methodIndex: 2 }, 'get_captions', {
      videoId: 'v',
      captionId: 'c',
    }),
  ).rejects.toMatchObject({ code: 'integrations.scope_missing' });
  expect(requests).toEqual([]);
});

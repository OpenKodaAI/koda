import { expect, it } from 'vitest';
import { fixture, github } from './fixture';

const gmail = { ...github, integrationId: 'gmail' };
const header = (name: string, value: string) => ({ name, value });
const mail = (headers: object[], labelIds: string[] = []) => ({ labelIds, payload: { headers } });

it('L16 AC 47: a search says who each mail is from, what it is about and when it came', async () => {
  const { native, requests } = fixture([
    Response.json({ threads: [{ id: 't1', snippet: 'Hello' }, { id: 't2' }] }),
    Response.json({
      messages: [
        mail([header('Subject', 'Proposal'), header('From', 'me@example.org')]),
        mail(
          [
            header('Subject', 'Re: Proposal'),
            header('From', 'Ana <ana@example.org>'),
            header('Reply-To', 'Team <team@example.org>'),
            header('Message-Id', '<m2@example.org>'),
            header('Date', 'Fri, 2 Jan 2026 10:00:00 +0000'),
          ],
          ['INBOX', 'UNREAD'],
        ),
      ],
    }),
    // A thread that is gone in between keeps its id.
    new Response(null, { status: 404 }),
  ]);
  const { data } = await native.execute(gmail, 'search_threads', { q: 'new' });
  expect(data).toEqual({
    threads: [
      {
        id: 't1',
        snippet: 'Hello',
        subject: 'Proposal',
        from: 'Ana <ana@example.org>',
        replyTo: 'team@example.org',
        messageId: '<m2@example.org>',
        date: 'Fri, 2 Jan 2026 10:00:00 +0000',
        unread: true,
      },
      { id: 't2' },
    ],
  });
  expect(requests[1]?.url).toBe(
    'https://gmail.googleapis.com/gmail/v1/users/me/threads/t1?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Date&metadataHeaders=Message-ID',
  );
});

it('L16 AC 47: describes the first ten threads of a long search only', async () => {
  const threads = Array.from({ length: 30 }, (_, n) => ({ id: `t${n}` }));
  const { native, requests } = fixture([
    Response.json({ threads }),
    ...threads.slice(0, 10).map(() => Response.json({ messages: [mail([])] })),
  ]);
  const { data } = await native.execute(gmail, 'search_threads', { q: 'new' });
  expect((data as { threads: unknown[] }).threads).toHaveLength(30);
  expect(requests).toHaveLength(11);
});

it('L16 AC 47: archives one message or a whole thread, and needs to know which', async () => {
  const { native, requests } = fixture([Response.json({ id: 't1' })]);
  await native.execute(gmail, 'archive', { threadId: 't1' });
  expect(requests[0]?.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/modify');
  for (const args of [{}, { id: 'm1', threadId: 't1' }])
    await expect(native.execute(gmail, 'archive', args)).rejects.toMatchObject({
      code: 'tool.invalid_input',
    });
  expect(requests).toHaveLength(1);
});

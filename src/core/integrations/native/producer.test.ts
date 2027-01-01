import { expect, it } from 'vitest';
import { fixture, github } from './fixture';
it('L16 AC 27: Gmail identity and Telegram bot identity stay bound to their own credential forms', async () => {
  const { native, requests } = fixture([
    Response.json({ emailAddress: 'a@example.invalid' }),
    Response.json({
      ok: true,
      result: { id: 7, username: 'testbot', first_name: 'Test', is_bot: true },
    }),
  ]);
  expect((await native.identity({ ...github, integrationId: 'gmail' })).externalId).toBe(
    'a@example.invalid',
  );
  expect(requests[0]?.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/profile');
  const telegram = { ...github, integrationId: 'telegram', methodIndex: 0, token: '123:fake_bot' };
  expect((await native.identity(telegram)).externalId).toBe('7');
  expect(requests[1]?.url).toBe('https://api.telegram.org/bot123:fake_bot/getMe');
  expect(requests[1]?.headers.has('authorization')).toBe(false);
  await expect(native.test({ ...telegram, token: '123:bot/other' })).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  expect(requests).toHaveLength(2);
});
const reads: [string, number, string, object, object, string, string, unknown][] = [
  [
    'google-calendar',
    1,
    'list_events',
    { calendar: 'primary', timeMin: '2026-01-01T00:00:00Z', timeMax: '2026-01-02T00:00:00Z' },
    { items: [{ id: 'e', status: 'confirmed', description: github.token }] },
    'https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=2026-01-01T00%3A00%3A00Z&timeMax=2026-01-02T00%3A00%3A00Z',
    'Bearer ',
    { items: [{ id: 'e', status: 'confirmed' }] },
  ],
  [
    'youtube',
    2,
    'list_playlist_items',
    { playlistId: 'p1' },
    { items: [{ id: 'i', snippet: { resourceId: { videoId: 'v1' }, extra: github.token } }] },
    'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=p1&maxResults=50',
    '',
    { items: [{ id: 'i', snippet: { resourceId: { videoId: 'v1' } } }] },
  ],
  [
    'zoom',
    1,
    'list_meetings',
    { user: 'me' },
    { meetings: [{ id: 5, topic: 'Test', password: github.token }] },
    'https://api.zoom.us/v2/users/me/meetings',
    'Bearer ',
    { meetings: [{ id: '5', topic: 'Test' }] },
  ],
  [
    'discord',
    0,
    'read_messages',
    { channel: '123' },
    [{ id: 'a', content: 'text', extra: github.token }],
    'https://discord.com/api/v10/channels/123/messages',
    'Bot ',
    [{ id: 'a', content: 'text' }],
  ],
];
it.each(reads)(
  'L16 AC 27: %s producer read keeps only declared fields',
  async (integrationId, methodIndex, name, args, body, url, prefix, expected) => {
    const { native, requests } = fixture([Response.json(body)]);
    expect(await native.execute({ ...github, integrationId, methodIndex }, name, args)).toEqual({
      data: expected,
    });
    expect(requests[0]).toMatchObject({ url, method: 'GET' });
    expect(requests[0]?.headers.get(prefix ? 'authorization' : 'X-Goog-Api-Key')).toBe(
      prefix + github.token,
    );
  },
);
it('L16 AC 27 Zoom uses only issued scopes and a separate unsigned recording request', async () => {
  const grant = Response.json({
    access_token: 'temporary',
    expires_in: 3600,
    scope: 'meeting:read:meeting:admin cloud_recording:read:meeting_transcript:admin',
  });
  const link = 'https://us02web.zoom.us/rec/meeting/transcript/download/issued';
  const { native, requests } = fixture([
    grant,
    Response.json({ users: [{ id: 'u' }] }),
    Response.json({ download_url: link }),
    new Response('WEBVTT'),
    Response.json({ download_url: 'https://wrong.invalid/rec/meeting/transcript/download/x' }),
  ]);
  const zoom = { ...github, integrationId: 'zoom' };
  const identity = await native.identity({
    ...zoom,
    methodIndex: 2,
    fields: { accountId: 'tenant', clientId: 'app', clientSecret: 'example-only' },
  });
  expect(identity.scopes).toEqual([
    'meeting:read:meeting',
    'cloud_recording:read:meeting_transcript',
  ]);
  expect((await native.execute(zoom, 'get_transcript', { meetingId: '123' })).data).toEqual({
    text: 'WEBVTT',
  });
  expect(requests[3]?.headers.has('authorization')).toBe(false);
  await expect(native.execute(zoom, 'get_transcript', { meetingId: '123' })).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(requests).toHaveLength(5);
});

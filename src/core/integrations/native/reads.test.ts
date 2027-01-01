import { it, expect } from 'vitest';
import { github, fixture } from './fixture';
const times = { timeMin: '2026-10-01T00:00:00Z', timeMax: '2026-10-02T00:00:00Z' };
const video = { id: 'v', snippet: { title: 'A', channelId: 'c' } };
const zoom = { user: 'me', topic: 'test', start_time: times.timeMin, duration: 20 };
const team = { teamId: 't', projectId: 'p', deploymentId: 'd' };
const cases: [string, string, object, object, string, string][] = [
  [
    'gmail',
    'search_threads',
    { q: 'new', pageToken: 'page' },
    { threads: [{ id: 't' }], nextPageToken: 'next' },
    'GET',
    '/gmail/v1/users/me/threads?q=new&pageToken=page',
  ],
  [
    'gmail',
    'list_labels',
    {},
    { labels: [{ id: 'a', name: 'A' }] },
    'GET',
    '/gmail/v1/users/me/labels',
  ],
  ['gmail', 'archive', { id: 'm' }, { id: 'm' }, 'POST', '/gmail/v1/users/me/messages/m/modify'],
  [
    'gmail',
    'label',
    { id: 'm', addLabelIds: ['label'] },
    { id: 'm' },
    'POST',
    '/gmail/v1/users/me/messages/m/modify',
  ],
  [
    'google-calendar',
    'create_event',
    { ...times, attendees: ['a@example.org'], calendar: 'primary', summary: 'A' },
    { id: 'e', status: 'confirmed' },
    'POST',
    '/calendar/v3/calendars/primary/events?sendUpdates=all',
  ],
  [
    'google-calendar',
    'list_calendars',
    {},
    { items: [] },
    'GET',
    '/calendar/v3/users/me/calendarList',
  ],
  [
    'google-calendar',
    'free_busy',
    { ...times, calendars: ['primary'] },
    { calendars: { primary: { busy: [] } } },
    'POST',
    '/calendar/v3/freeBusy',
  ],
  [
    'google-calendar',
    'delete_event',
    { calendar: 'primary', eventId: 'e' },
    {},
    'DELETE',
    '/calendar/v3/calendars/primary/events/e?sendUpdates=none',
  ],
  [
    'youtube',
    'get_video',
    { id: 'v' },
    { items: [video] },
    'GET',
    '/youtube/v3/videos?part=snippet&id=v',
  ],
  [
    'youtube',
    'get_channel',
    { id: 'c' },
    { items: [] },
    'GET',
    '/youtube/v3/channels?part=snippet&id=c',
  ],
  [
    'youtube',
    'search',
    { q: 'q' },
    { items: [] },
    'GET',
    '/youtube/v3/search?part=snippet&q=q&type=video&maxResults=50',
  ],
  ['zoom', 'get_meeting', { meetingId: '1' }, { id: 1 }, 'GET', '/v2/meetings/1'],
  ['zoom', 'create_meeting', zoom, { id: 1 }, 'POST', '/v2/users/me/meetings'],
  [
    'vercel',
    'get_runtime_logs',
    team,
    { message: 'ok', level: 'info' },
    'GET',
    '/v1/projects/p/deployments/d/runtime-logs?teamId=t',
  ],
  ['vercel', 'promote', team, {}, 'POST', '/v10/projects/p/promote/d?teamId=t'],
  ['vercel', 'list_projects', { teamId: 't' }, { projects: [] }, 'GET', '/v9/projects?teamId=t'],
  [
    'intercom',
    'search_contacts',
    { email: 'a@example.org' },
    { data: [] },
    'POST',
    '/contacts/search',
  ],
  [
    'intercom',
    'search_articles',
    { phrase: 'test' },
    { data: { articles: [] } },
    'GET',
    '/articles/search?phrase=test&page=1',
  ],
  [
    'bitbucket',
    'comment',
    { workspace: 'a', repo: 'r', issueId: 1, body: 'hi' },
    { id: 1 },
    'POST',
    '/2.0/repositories/a/r/pullrequests/1/comments',
  ],
  [
    'bitbucket',
    'list_repositories',
    { workspace: 'a' },
    { values: [] },
    'GET',
    '/2.0/repositories/a',
  ],
  [
    'bitbucket',
    'list_pipelines',
    { workspace: 'a', repo: 'r' },
    { values: [] },
    'GET',
    '/2.0/repositories/a/r/pipelines/',
  ],
  [
    'google-drive',
    'update_file',
    { id: 'f', text: 'sample' },
    { id: 'f' },
    'PATCH',
    '/upload/drive/v3/files/f?uploadType=media',
  ],
  [
    'dropbox',
    'delete',
    { path: 'id:file' },
    { metadata: { id: 'id:file', name: 'f' } },
    'POST',
    '/2/files/delete_v2',
  ],
  [
    'dropbox',
    'search',
    { query: 'file' },
    { matches: [], has_more: false },
    'POST',
    '/2/files/search_v2',
  ],
  ['microsoft', 'search', { query: 'file' }, { value: [] }, 'POST', '/v1.0/search/query'],
  [
    'microsoft',
    'upload',
    { drive: 'd', folder: 'root', name: 'a.txt', text: 'A' },
    { id: 'f', name: 'a.txt' },
    'PUT',
    '/v1.0/drives/d/root:/a.txt:/content',
  ],
  ['microsoft', 'delete', { drive: 'd', item: 'f' }, {}, 'DELETE', '/v1.0/drives/d/items/f'],
];
it.each(cases)(
  'L16 AC 27 %s %s sends the expected request',
  async (integrationId, name, args, data, method, path) => {
    const { native, requests } = fixture([Response.json(data)]);
    await native.execute(
      { ...github, integrationId, ...(integrationId === 'intercom' ? { region: 'eu' } : {}) },
      name,
      args,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe(method);
    expect(requests[0]?.url.endsWith(path)).toBe(true);
  },
);
it('L16 AC 27 refuses a different video owner before requesting captions', async () => {
  const { native, requests } = fixture([
    Response.json({ items: [{ ...video, id: 'other' }] }),
    Response.json({ items: [video] }),
  ]);
  await expect(
    native.execute({ ...github, integrationId: 'youtube' }, 'get_captions', {
      videoId: 'v',
      captionId: 'track',
    }),
  ).rejects.toMatchObject({ code: 'integrations.account_mismatch' });
  expect(requests).toHaveLength(2);
});

import { expect, it } from 'vitest';
import { eventFixture, NOW } from './fixture';

const SITE = 'https://acme.atlassian.net';
const email = 'ada.lovelace@example.com';
const token = 'synthetic-jira-token';
const issue = (id: string, updated: number) => ({
  id,
  key: `WEB-${id}`,
  fields: {
    created: '2026-02-01T10:00:00.000+0100',
    updated: new Date(updated).toISOString().replace('Z', '+0000'),
  },
});

function jira() {
  const vendor = {
    reply: (_body: Record<string, unknown>): object | Response => ({ issues: [] }),
    asked: [] as Record<string, unknown>[],
  };
  const f = eventFixture('jira', async (request) => {
    const body = (await request.clone().json()) as Record<string, unknown>;
    vendor.asked.push(body);
    return vendor.reply(body);
  });
  f.state.secret = JSON.stringify({ site: SITE, email, token });
  f.state.origins = [SITE];
  const poll = (cursor: string | null) =>
    f.poll(cursor, { on: 'jira-project:900', events: ['issue.changed'] });
  return { ...f, vendor, poll };
}

it('L17 AC 36: a changed issue of a project is told with its id and nothing that it says', async () => {
  const x = jira();
  const first = await x.poll(null);
  expect(first.events).toEqual([]);
  expect(x.vendor.asked[0]).toMatchObject({ maxResults: 1 });
  x.clock.advance(5 * 60_000);
  x.vendor.reply = () => ({ issues: [issue('7', NOW + 1_000)] });
  const second = await x.poll(first.cursor);
  expect(second.events).toMatchObject([
    {
      event: 'issue.changed',
      key: `issue:7:changed:${NOW + 1_000}`,
      resource: 'jira-project:900',
      fields: { issue: '7', created: '2026-02-01T09:00:00.000Z' },
      raw: { id: '7', key: 'WEB-7' },
    },
  ]);
  // A time without a zone would be read in the zone of the profile, so it asks for minutes.
  expect(x.vendor.asked[1]).toMatchObject({
    jql: 'project = "900" AND updated >= -7m ORDER BY updated ASC',
    fields: ['created', 'updated'],
  });
  const [call] = x.requests;
  expect(call?.url.href).toBe(`${SITE}/rest/api/3/search/jql`);
  expect(call?.policy).toMatchObject({ origins: [SITE] });
  expect(call?.request.redirect).toBe('manual');
  expect(call?.request.headers.get('authorization')).toBe(
    `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`,
  );
  expect(x.hidden).toEqual(expect.arrayContaining([email, token]));
});

it('L18 §5.7.2: every page of a long answer is read, and a wrong clock here loses nothing', async () => {
  const x = jira();
  const late = { headers: { date: new Date(NOW + 3_600_000).toUTCString() } };
  x.vendor.reply = () => Response.json({ issues: [] }, late);
  const first = await x.poll(null);
  expect(JSON.parse(first.cursor)).toEqual({ at: NOW + 3_600_000, skew: 3_600_000 });
  x.vendor.reply = ({ nextPageToken }) =>
    nextPageToken === 'two'
      ? { issues: [issue('2', NOW + 3_660_000)] }
      : { issues: [issue('1', NOW + 3_600_000)], nextPageToken: 'two' };
  x.clock.advance(60_000);
  const { events, gap } = await x.poll(first.cursor);
  expect(events).toHaveLength(2);
  expect(gap).toBeUndefined();
  expect(x.vendor.asked[1]?.['jql']).toContain('updated >= -3m');
  x.vendor.reply = () => ({ issues: [issue('1', NOW)], nextPageToken: 'more' });
  expect((await x.poll(first.cursor)).gap).toBe(true);
});

it('L18 §5.7.1: Jira offers no event to a trigger and asks for its own credential', () => {
  const x = jira();
  expect(x.definition).toMatchObject({ events: [], minPollSeconds: 120 });
  expect(x.definition.needs?.('acc_1')).toBeUndefined();
  x.state.api = false;
  expect(x.definition.needs?.('acc_1')).toBe('api-credential');
});

it.each([
  ['another host', { site: 'https://acme.example.com' }],
  ['a longer host', { site: 'https://acme.atlassian.net.example.com' }],
  ['a port', { site: 'https://acme.atlassian.net:8443' }],
  ['a path', { site: 'https://acme.atlassian.net/' }],
  ['a user', { site: 'https://me@acme.atlassian.net' }],
  ['plain text', { site: 'http://acme.atlassian.net' }],
  ['no e-mail', { email: 'ada' }],
  ['one field more', { note: 'x' }],
  ['too much', { token: 'x'.repeat(5_000) }],
])('R4281: a stored credential with %s is not used', async (_name, patch) => {
  const x = jira();
  const site = 'site' in patch ? patch.site : SITE;
  x.state.secret = JSON.stringify({ site: SITE, email, token, ...patch });
  await expect(x.poll(null)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  x.state.origins = [site];
  const error: unknown = await x.poll(null).catch((reason: unknown) => reason);
  expect(error).toMatchObject({ code: 'integrations.api_credential_invalid' });
  expect(JSON.stringify(error)).not.toContain(token);
  expect(JSON.stringify(error)).not.toContain(email);
  expect(x.requests).toEqual([]);
});

it('R4281: a redirect of the site is not followed', async () => {
  const x = jira();
  x.vendor.reply = () =>
    new Response(null, { status: 302, headers: { location: 'https://evil.example.com/' } });
  await expect(x.poll(null)).rejects.toMatchObject({ code: 'net.unreachable' });
  expect(x.requests).toHaveLength(1);
});

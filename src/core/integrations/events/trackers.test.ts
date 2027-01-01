import { expect, it } from 'vitest';
import { eventFixture, TOKEN } from './fixture';
import { trackerHttp } from './trackers';

const signal = new AbortController().signal;
const failure = (code: string, message = 'No', status = 400, headers = {}) =>
  Response.json({ data: null, errors: [{ message, extensions: { code } }] }, { status, headers });

function linear(reply: () => object | Response) {
  const f = eventFixture('linear', reply);
  return { ...f, ask: () => trackerHttp(f.deps).linear('acc_1', 'query', { id: 'x' }, signal) };
}
const SITE = 'https://acme.atlassian.net';
function jira(reply: () => object | Response) {
  const f = eventFixture('jira', reply);
  f.state.secret = JSON.stringify({ site: SITE, email: 'ada@example.com', token: TOKEN });
  f.state.origins = [SITE];
  const http = trackerHttp(f.deps);
  return { ...f, http, ask: (call: object) => http.jira('acc_1', { path: '/x', ...call }, signal) };
}

it('L17 §5.10.5: an answer of Linear says what its refusal means for the change', async () => {
  expect(await linear(() => ({ data: { issue: null } })).ask()).toEqual({ issue: null });
  expect(await linear(() => failure('INPUT_ERROR', 'Entity not found: Issue')).ask()).toBeNull();
  for (const [reply, code] of [
    [failure('INPUT_ERROR', 'stateId is not in the team', 200), 'rpc.invalid_input'],
    [failure('FORBIDDEN'), 'integrations.scope_missing'],
    [failure('AUTHENTICATION_ERROR'), 'integrations.api_credential_invalid'],
    [new Response(null, { status: 401 }), 'integrations.api_credential_invalid'],
    [failure('INTERNAL_SERVER_ERROR'), 'net.unreachable'],
    [new Response('<html>', { status: 200 }), 'net.unreachable'],
    [new Response(null, { status: 502 }), 'net.unreachable'],
  ] as const)
    await expect(linear(() => reply).ask()).rejects.toMatchObject({ code });
});

it('L17 AC 68: the time that a limit of Linear asks for is kept', async () => {
  const x = linear(() => ({}));
  const reset = { 'x-ratelimit-requests-reset': String(x.clock.now() + 600_000) };
  await expect(
    linear(() => failure('RATELIMITED', 'Slow down', 400, reset)).ask(),
  ).rejects.toMatchObject({
    code: 'rpc.rate_limited',
    messageRef: { params: { retryAfterMs: 600_000 } },
  });
});

it('L17 §5.10.5: Jira answers a missing issue with null and an unwanted value with a refusal', async () => {
  expect(await jira(() => new Response('{}', { status: 404 })).ask({})).toBeNull();
  expect(await jira(() => new Response(null, { status: 204 })).ask({ method: 'PUT' })).toEqual({});
  for (const [status, code] of [
    [400, 'rpc.invalid_input'],
    [401, 'integrations.api_credential_invalid'],
    [403, 'integrations.scope_missing'],
    [429, 'rpc.rate_limited'],
    [500, 'net.unreachable'],
  ] as const)
    await expect(
      jira(() => Response.json({ errorMessages: ['No'] }, { status })).ask({}),
    ).rejects.toMatchObject({ code });
});

it('R4281: a change for another site is not sent', async () => {
  const x = jira(() => ({}));
  await expect(x.ask({ method: 'PUT', site: 'other.atlassian.net' })).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  expect(x.requests).toEqual([]);
  await x.ask({ method: 'PUT', site: 'acme.atlassian.net', json: { a: 1 } });
  expect(x.requests[0]?.request.method).toBe('PUT');
  expect(x.http.jiraSite('acc_1')).toBe('acme.atlassian.net');
});

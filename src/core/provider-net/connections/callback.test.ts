import {
  f,
  complete,
  accountTarget,
  redirectFixture,
  enableCimd,
  caller,
  read,
} from '../../../../test/fixtures/mcp-oauth/harness';
import { expect, it } from 'vitest';
import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import { listenOAuth } from './index';
it('L16 §5.1.1: names localhost for a service that refuses the number, and listens on 127.0.0.1', async () => {
  const ctl = new AbortController();
  const input = {
    state: 'named',
    ephemeral: false,
    signal: ctl.signal,
    host: 'localhost',
  } as const;
  const listener = await listenOAuth(input);
  try {
    expect(listener.uri).toBe('http://localhost:47613/oauth/callback');
    const query = '?state=named&code=sample';
    const byNumber = await fetch(KODA_OAUTH_REDIRECTS[0] + query);
    expect(byNumber.status).toBe(400);
    expect((await fetch(listener.uri + query)).status).toBe(200);
    expect((await listener.callback)?.get('code')).toBe('sample');
  } finally {
    ctl.abort();
  }
});
it('L15 AC 7, L15 AC 9, L15 AC 28: reserve all fixed ports, fall back to ephemeral DCR and keep invalid callbacks out', async () => {
  const ctl = new AbortController();
  const open = (ephemeral = false) =>
    listenOAuth({ state: 'test-state', ephemeral, signal: ctl.signal });
  try {
    const first = await open();
    expect(first.uri).toBe(KODA_OAUTH_REDIRECTS[0]);
    expect((await open()).uri).toBe(KODA_OAUTH_REDIRECTS[1]);
    expect((await open()).uri).toBe(KODA_OAUTH_REDIRECTS[2]);
    await expect(open()).rejects.toMatchObject({ code: 'mcp.oauth_ports_unavailable' });
    const extra = await open(true);
    expect(extra.ephemeral).toBe(true);
    expect(KODA_OAUTH_REDIRECTS).not.toContain(extra.uri);
    for (const query of ['', '?state=bad', '?state=test-state&state=bad']) {
      const r = await fetch(first.uri + query);
      expect(r.status).toBe(400);
      await r.text();
    }
    const valid = await fetch(first.uri + '?state=test-state&code=sample');
    expect(valid.status).toBe(200);
    expect(await valid.text()).not.toMatch(/sample|script|test-state/);
    expect((await first.callback)?.get('code')).toBe('sample');
    ctl.abort();
    expect(await extra.callback).toBeNull();
  } finally {
    ctl.abort();
  }
});
it('L15 AC 7 and L15 AC 8: full loopback authorization uses first port and an ephemeral registration when all three are held', async () => {
  f.deps.listen = listenOAuth;
  await complete();
  const first = new URL(f.browser.mock.calls[0]?.[0] ?? '');
  expect(first.searchParams.get('redirect_uri')).toBe(KODA_OAUTH_REDIRECTS[0]);
  const ctl = new AbortController();
  try {
    for (const uri of KODA_OAUTH_REDIRECTS) {
      const held = await listenOAuth({ signal: ctl.signal, state: 'other', ephemeral: false });
      expect(held.uri).toBe(uri);
    }
    await complete();
    const temporary = new URL(f.browser.mock.calls[1]?.[0] ?? '');
    expect(f.as.data.redirects).toEqual([temporary.searchParams.get('redirect_uri')]);
    expect(KODA_OAUTH_REDIRECTS).not.toContain(f.as.data.redirects[0]);
    expect(f.as.data.deletes).toBe(2);
  } finally {
    ctl.abort();
  }
});

it('L15 AC 7: catalogue-bound CIMD completes PKCE on the first registered callback', async () => {
  const issuer = 'https://auth.test';
  const target = accountTarget('https://tools.test/mcp', issuer);
  const document = 'https://fixture.test/oauth/client.json';
  redirectFixture(issuer);
  f.deps.listen = listenOAuth;
  await enableCimd(document);
  const { flowId } = await f.auth.authorize(target, caller);
  expect(await read(flowId)).toMatchObject({ state: 'completed' });
  const params = new URL(f.browser.mock.calls[0]?.[0] ?? '').searchParams;
  expect(params.get('redirect_uri')).toBe(KODA_OAUTH_REDIRECTS[0]);
  expect(params.get('client_id')).toBe(document);
  expect(params.get('code_challenge_method')).toBe('S256');
  expect(params.get('resource')).toBe(target.resource);
  expect(f.as.data.resources).toEqual([target.resource]);
  expect(f.as.data.registers).toBe(0);
  await f.auth.discard(flowId, caller);
});

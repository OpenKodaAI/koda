import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeProviderServer, type FakeProviderServer } from '.';

/** The fake provider server skeleton (L28 §5.3): loopback, default shapes, scripts, records. */

let server: FakeProviderServer;
afterEach(() => server.close());

function call(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(`${server.url}${path}`, { headers }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('fake provider server', () => {
  it('listens on loopback and answers the OpenAI-compatible list', async () => {
    server = await startFakeProviderServer();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await call('/v1/models');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      data: expect.arrayContaining([expect.objectContaining({ id: 'fake-model' })]),
    });
  });

  it('plays scripted replies first, then falls back to the defaults', async () => {
    server = await startFakeProviderServer();
    server.script('GET', '/v1/models', { status: 401, json: { error: 'bad key' } });
    server.script('GET', '/v1/models', {
      status: 429,
      json: {},
      headers: { 'retry-after': '2' },
    });
    expect((await call('/v1/models')).status).toBe(401);
    expect((await call('/v1/models')).status).toBe(429);
    expect((await call('/v1/models')).status).toBe(200);
  });

  it('records every request with its headers', async () => {
    server = await startFakeProviderServer();
    await call('/api/version', { authorization: 'Bearer test-key' });
    expect(server.requests).toEqual([
      expect.objectContaining({
        method: 'GET',
        path: '/api/version',
        headers: expect.objectContaining({ authorization: 'Bearer test-key' }),
      }),
    ]);
  });
});

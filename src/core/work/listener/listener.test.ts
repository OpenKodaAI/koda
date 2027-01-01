import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import { createIntake, createListener, parseBody, signHook, verifyHook } from '.';
import type { HookRequest, HookResponse, HookRoute, ListenLoopback } from './ports';

const KEY = "It's a Secret to Everybody";
const bytes = (text: string) => new TextEncoder().encode(text);

/** A machine with taken ports. `send` reaches the open server. */
function machine(taken: number[] = []) {
  const busy = new Set(taken);
  let handle: ((request: HookRequest) => Promise<HookResponse>) | undefined;
  const bound: number[] = [];
  const listen: ListenLoopback = (port, next) => {
    if (busy.has(port)) return Promise.resolve(null);
    busy.add(port);
    bound.push(port);
    handle = next;
    return Promise.resolve({
      port,
      post: () => Promise.resolve(202),
      close: () => {
        busy.delete(port);
        return Promise.resolve();
      },
    });
  };
  return { busy, bound, listen, send: (request: HookRequest) => handle?.(request) };
}

function request(patch: Partial<HookRequest> & { body?: string } = {}) {
  const read = vi.fn((limit: number) => {
    const body = bytes(patch.body ?? '{}');
    return Promise.resolve(body.length > limit ? null : body);
  });
  return {
    method: 'POST',
    path: '/hooks/0123456789abcdef',
    headers: { 'content-type': 'application/json' },
    read,
    ...patch,
  };
}

function setup(taken: number[] = [], base: string | null = null) {
  const settings = { port: 47_823, base };
  const m = machine(taken);
  const failed = vi.fn();
  let needed = true;
  const listener = createListener({
    listen: m.listen,
    settings: { port: () => settings.port, baseUrl: () => settings.base },
    failed,
  });
  const route = vi.fn<HookRoute>(() => Promise.resolve({ status: 202 }));
  listener.add('/hooks/', route, () => needed);
  return { ...m, settings, failed, listener, route, need: (on: boolean) => (needed = on) };
}

it('L18 AC 78: a taken port moves the listener, says so once, and the tunnel no longer counts', async () => {
  const t = setup([47_823], 'https://koda.example/');
  await t.listener.sync();
  await t.listener.sync();
  expect(t.bound).toEqual([47_824]);
  expect(t.failed).toHaveBeenCalledExactlyOnceWith({ code: 'port_moved', port: 47_823 });
  expect(t.listener.address()).toEqual({ base: 'http://127.0.0.1:47824', reachability: 'local' });
  // Once the configured port is free it is used again.
  t.busy.delete(47_823);
  await t.listener.sync();
  expect(t.listener.address()).toEqual({ base: 'https://koda.example', reachability: 'tunnel' });
  expect(t.busy).toEqual(new Set([47_823]));
});

it('L18 AC 78: without a tunnel a moved port is no failure', async () => {
  const t = setup([47_823]);
  await t.listener.sync();
  expect(t.failed).not.toHaveBeenCalled();
  expect(t.listener.address().base).toBe('http://127.0.0.1:47824');
});

it('L18 §6: the port and ten more are tried', async () => {
  const taken = Array.from({ length: 11 }, (_, i) => 47_823 + i);
  const t = setup(taken);
  await t.listener.sync();
  await t.listener.sync();
  expect(t.failed).toHaveBeenCalledExactlyOnceWith({ code: 'port_in_use', port: 47_823 });
  expect(await t.listener.post('/hooks/x', {}, '')).toBe(503);
  t.busy.delete(47_833);
  await t.listener.sync();
  expect(t.bound).toEqual([47_833]);
});

it('L18 §5.5: is off until something needs it, and follows its setting', async () => {
  const t = setup();
  t.need(false);
  await t.listener.sync();
  expect(t.bound).toEqual([]);
  t.need(true);
  await t.listener.sync();
  t.settings.port = 50_000;
  await t.listener.sync();
  expect(t.busy).toEqual(new Set([50_000]));
  t.need(false);
  await t.listener.sync();
  expect(t.busy.size).toBe(0);
  t.need(true);
  await t.listener.close();
  await t.listener.sync();
  expect(t.busy.size).toBe(0);
});

it('L18 §4.3: a web page, an upgrade and any other path or method are 404 before the route', async () => {
  const t = setup();
  await t.listener.sync();
  for (const patch of [
    { headers: { origin: 'https://a.example' } },
    { headers: { upgrade: 'websocket' } },
    { headers: { upgrade: 'h2c, websocket' } },
    { method: 'GET' },
    { path: '/' },
    { path: '/hooks/' },
    { path: '/hooks/0123456789abcdef/x' },
    { path: '/events/0123456789abcdef' },
  ])
    expect((await t.send(request(patch)))?.status).toBe(404);
  expect(t.route).not.toHaveBeenCalled();
  expect((await t.send(request()))?.status).toBe(202);
  // A sender that speaks HTTP/2 offers it and takes HTTP/1.1.
  expect((await t.send(request({ headers: { upgrade: 'h2c' } })))?.status).toBe(202);
});

it('L18 §6: after a failure of the system the next change opens the listener', async () => {
  const m = machine();
  let broken = true;
  const listener = createListener({
    listen: (...args) =>
      broken
        ? Promise.reject(Object.assign(new Error('EMFILE'), { code: 'EMFILE' }))
        : m.listen(...args),
    settings: { port: () => 47_823, baseUrl: () => null },
    failed: vi.fn(),
  });
  listener.add(
    '/hooks/',
    () => Promise.resolve({ status: 202 }),
    () => true,
  );
  await expect(listener.sync()).rejects.toThrow('EMFILE');
  broken = false;
  await listener.sync();
  expect(m.bound).toEqual([47_823]);
  broken = true;
  await listener.close();
  expect(m.busy.size).toBe(0);
});

it('L18 AC 13: the 61st request in a minute is refused without reading its body', async () => {
  const clock = new FakeClock();
  const intake = createIntake(clock);
  const gate = { token: 'a', perMinute: 60, bodyLimit: 100 };
  for (let i = 0; i < 60; i += 1) {
    expect(await intake.body(request(), gate)).toHaveProperty('body');
    clock.advance(500);
  }
  const late = request();
  expect(await intake.body(late, gate)).toEqual({
    step: 2,
    status: 429,
    headers: { 'retry-after': '30' },
  });
  expect(late.read).not.toHaveBeenCalled();
  expect(await intake.body(request(), { ...gate, token: 'b' })).toHaveProperty('body');
  clock.advance(30_000);
  expect(await intake.body(request(), gate)).toHaveProperty('body');
});

it('L18 AC 11: a body over the limit is 413, declared or not, and other types are 415', async () => {
  const intake = createIntake(new FakeClock());
  const gate = { token: 'a', perMinute: 60, bodyLimit: 4 };
  const json = { 'content-type': 'application/json' };
  const declared = request({ headers: { ...json, 'content-length': '5' } });
  expect(await intake.body(declared, gate)).toEqual({ step: 3, status: 413 });
  expect(declared.read).not.toHaveBeenCalled();
  expect(await intake.body(request({ body: '12345' }), gate)).toEqual({ step: 3, status: 413 });
  for (const type of ['text/plain', 'application/json; charset=latin1', undefined])
    expect(await intake.body(request({ headers: { 'content-type': type } }), gate)).toEqual({
      step: 4,
      status: 415,
    });
  const utf8 = request({ headers: { 'content-type': 'Application/JSON; charset="UTF-8"' } });
  expect(await intake.body(utf8, gate)).toHaveProperty('body');
});

it('L18 §4.3: only UTF-8 JSON of 32 levels is parsed', () => {
  const nested = (n: number) => bytes('['.repeat(n) + ']'.repeat(n));
  expect(parseBody(nested(32))).toBeDefined();
  expect(parseBody(nested(33))).toBeUndefined();
  expect(parseBody(nested(200_000))).toBeUndefined();
  expect(parseBody(bytes(`{"a":"${'['.repeat(40)}\\"["}`))).toBeDefined();
  expect(parseBody(bytes('{"a":'))).toBeUndefined();
  expect(parseBody(new Uint8Array([0x22, 0xff, 0x22]))).toBeUndefined();
});

/** Examples published by the vendors (docs/research/integrations/verification.md). */
const PUBLISHED = [
  {
    name: 'github (docs, validating webhook deliveries)',
    scheme: 'github',
    secret: KEY,
    now: 0,
    body: 'Hello, World!',
    id: 'delivery-1',
    headers: {
      'x-hub-signature-256':
        'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
      'x-github-delivery': 'delivery-1',
    },
  },
  {
    name: 'standard (Svix manual verification)',
    scheme: 'standard',
    secret: `whsec_${'plJ3nmyCDGBKInavdOK15jsl'}`,
    now: 1_731_705_121,
    body: '{"event_type":"ping","data":{"success":true}}',
    id: 'msg_loFOjxBNrRLzqYUf',
    headers: {
      'webhook-id': 'msg_loFOjxBNrRLzqYUf',
      'webhook-timestamp': '1731705121',
      'webhook-signature': 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=',
    },
  },
] as const;

it.each(PUBLISHED)('L18 AC 12: verifies the published example of $name', (vector) => {
  const verify = (
    patch: { headers?: Record<string, string | undefined>; body?: string; secret?: string } = {},
  ) =>
    verifyHook(
      vector.scheme,
      { headers: { ...vector.headers, ...patch.headers }, body: bytes(patch.body ?? vector.body) },
      patch.secret ?? vector.secret,
      vector.now * 1000,
    );
  expect(verify()).toEqual({ ok: true, deliveryId: vector.id });
  expect(verify({ body: `${vector.body} ` })).toMatchObject({ ok: false, status: 401 });
  expect(verify({ secret: 'whsec_AAAA' })).toMatchObject({ ok: false, status: 401 });
  const idHeader = vector.scheme === 'github' ? 'x-github-delivery' : 'webhook-id';
  expect(verify({ headers: { [idHeader]: undefined } })).toEqual({
    ok: false,
    step: 6,
    status: 400,
  });
});

// Synthetic: signed here with a made-up key, so it proves the algorithm only (R4111).
const SECRET = `whsec_${Buffer.from('a made-up key for this test only').toString('base64')}`;
const NOW = 1_800_000_000_000;

it.each(['koda', 'standard', 'github'] as const)(
  'L18 AC 12: %s accepts what Koda signs, and no other key, body or signature (synthetic)',
  (scheme) => {
    const headers = signHook(scheme, { body: '{}', deliveryId: 'd1', now: NOW }, SECRET);
    const verify = (body = '{}', secret = SECRET, now = NOW) =>
      verifyHook(scheme, { headers, body: bytes(body) }, secret, now);
    // The id of a `koda` delivery is not in what it signs, so the signed words count as well (R4643).
    const content = scheme === 'koda' ? { content: expect.stringMatching(/^[0-9a-f]{64}$/) } : {};
    expect(verify()).toEqual({ ok: true, deliveryId: 'd1', ...content });
    expect(verify('{ }')).toMatchObject({ status: 401 });
    expect(verify('{}', 'whsec_b3RoZXI=')).toMatchObject({ status: 401 });
    expect(verifyHook(scheme, { headers: {}, body: bytes('{}') }, SECRET, NOW).ok).toBe(false);
    if (scheme === 'github') return;
    expect(verify('{}', SECRET, NOW + 300_000).ok).toBe(true);
    for (const late of [301_000, -301_000])
      expect(verify('{}', SECRET, NOW + late)).toEqual({ ok: false, step: 6, status: 401 });
  },
);

it.each(['whsec_', 'whsec_not base64!', 'whsec_c2hvcnQ='])(
  'L18 §5.5: a standard secret that gives no real key verifies nothing: %s',
  (secret) => {
    // An empty key would let everybody sign.
    const mac = createHmac('sha256', '')
      .update(`d1.${NOW / 1000}.{}`)
      .digest('base64');
    const headers = {
      'webhook-id': 'd1',
      'webhook-timestamp': String(NOW / 1000),
      'webhook-signature': `v1,${mac}`,
    };
    expect(verifyHook('standard', { headers, body: bytes('{}') }, secret, NOW).ok).toBe(false);
  },
);

it('L18 AC 12: an id-less koda delivery is named by its time and body', () => {
  const at = (now: number) => {
    const headers: Record<string, string | undefined> = {
      ...signHook('koda', { body: '{}', deliveryId: 'x', now }, SECRET),
      'koda-delivery': undefined,
    };
    const verdict = verifyHook('koda', { headers, body: bytes('{}') }, SECRET, now);
    if (!verdict.ok) throw new Error('refused');
    return verdict.deliveryId;
  };
  expect(at(NOW)).toMatch(/^[0-9a-f]{64}$/);
  expect(at(NOW)).toBe(at(NOW));
  expect(at(NOW)).not.toBe(at(NOW + 1_000));
});

it('L18 §5.5: one of several signatures is enough while a key rotates', () => {
  const headers = signHook('koda', { body: '{}', deliveryId: 'x', now: NOW }, SECRET);
  const signature = headers['koda-signature']?.replace(',v1=', `,v1=${'0'.repeat(64)},v1=`);
  const sent = { headers: { ...headers, 'koda-signature': signature }, body: bytes('{}') };
  expect(verifyHook('koda', sent, SECRET, NOW).ok).toBe(true);
});

it('L24 §5.8.1: a request of a relay goes the same way without a server', async () => {
  const t = setup();
  const headers = { 'content-type': 'application/json' };
  const ask = (path: string, body = Buffer.from('{}')) =>
    t.listener.receive({ path, headers, body });
  t.route.mockImplementation(async (_token: string, request: HookRequest) => {
    const body = await request.read(4);
    return { status: body ? 202 : 413 };
  });
  expect(await ask(`hooks/${'a'.repeat(43)}`)).toBe(202);
  expect(await ask(`hooks/${'a'.repeat(43)}`, Buffer.alloc(5))).toBe(413);
  expect(await ask(`other/${'a'.repeat(43)}`)).toBe(404);
  expect(t.bound).toEqual([]);
  await t.listener.close();
  expect(await ask(`hooks/${'a'.repeat(43)}`)).toBe(503);
});

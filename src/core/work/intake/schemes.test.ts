import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SubscriptionScheme } from '@koda/contracts/entities/event-sources';
import { createSchemes, type SignedRequest } from './schemes';

/**
 * PUBLISHED: a digest printed by the vendor, recorded in docs/research/integrations.
 * SYNTHETIC: computed once with a key of 32 zero bytes and recorded there. It pins what is signed
 * and how it is written, and does not prove that the vendor signs the same way.
 */
const ZERO = '\0'.repeat(32);
const URL = 'https://tunnel.test/events/abc';
const text = (value: string) => new Uint8Array(Buffer.from(value));

interface Vector {
  scheme: SubscriptionScheme;
  origin: 'published' | 'synthetic';
  body: string;
  secret?: string;
  now?: number;
  headers: Record<string, string>;
  id: string;
}
const sha = (body: string, secret = ZERO) =>
  createHmac('sha256', secret).update(body).digest('hex');
const LINEAR_BODY = '{"webhookTimestamp":1700000000000}';
const SLACK_BODY = '{"event_id":"Ev1"}';
const STRIPE_BODY = '{"id":"evt_1"}';

const VECTORS: Vector[] = [
  {
    scheme: 'jira',
    origin: 'published',
    secret: "It's a Secret to Everybody",
    body: 'Hello World!',
    headers: {
      'x-hub-signature': 'sha256=a4771c39fbe90f317c7824e83ddef3caae9cb3d976c214ace1f2937e133263c9',
      'x-atlassian-webhook-identifier': 'd1',
    },
    id: 'd1',
  },
  {
    scheme: 'jira',
    origin: 'synthetic',
    body: '{"source":"jira"}',
    headers: {
      'x-hub-signature': 'sha256=56aa1601177e5ad0d50d23be22220896af87c15e97aed82e5816d1a874b9ff5f',
      'x-atlassian-webhook-identifier': 'd2',
    },
    id: 'd2',
  },
  {
    scheme: 'whatsapp',
    origin: 'synthetic',
    body: '{}',
    headers: {
      'x-hub-signature-256':
        'sha256=22f8eea909400af98adf3681a9f31923ef6b7fcba4abb553d92823a3e9d5c25e',
    },
    id: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
  },
  {
    scheme: 'sentry',
    origin: 'synthetic',
    body: '{"source":"sentry"}',
    headers: {
      'sentry-hook-signature': 'a5e5e10788eec5c46638447592a7f2eeed74ef32429ba05529159b02719de1ba',
      'request-id': 'r1',
    },
    id: 'r1',
  },
  {
    scheme: 'linear',
    origin: 'synthetic',
    body: LINEAR_BODY,
    now: 1_700_000_030_000,
    headers: { 'linear-signature': sha(LINEAR_BODY), 'linear-delivery': 'l1' },
    id: 'l1',
  },
  {
    scheme: 'slack',
    origin: 'synthetic',
    body: SLACK_BODY,
    now: 1_700_000_100_000,
    headers: {
      'x-slack-signature': `v0=${sha(`v0:1700000000:${SLACK_BODY}`)}`,
      'x-slack-request-timestamp': '1700000000',
    },
    id: 'Ev1',
  },
  {
    scheme: 'stripe',
    origin: 'synthetic',
    body: STRIPE_BODY,
    now: 1_700_000_100_000,
    headers: { 'stripe-signature': `t=1700000000,v1=${sha(`1700000000.${STRIPE_BODY}`)}` },
    id: 'evt_1',
  },
];

/** The recorded digests whose body carries no id: the signature holds, and the id is refused. */
const DIGESTS: Omit<Vector, 'id'>[] = [
  {
    scheme: 'linear',
    origin: 'synthetic',
    body: '{"source":"linear"}',
    headers: {
      'linear-signature': 'c16b7f7977a1efe8de98304dc38bfb50352dc077cdc563407655450318398e4c',
    },
  },
  {
    scheme: 'slack',
    origin: 'synthetic',
    body: '{"source":"slack"}',
    now: 1_700_000_000_000,
    headers: {
      'x-slack-signature': 'v0=e4ad3d498e1231283c556c62bcc5667d52dcaafd6281894c3cd19e822d68fdb0',
      'x-slack-request-timestamp': '1700000000',
    },
  },
  {
    scheme: 'stripe',
    origin: 'synthetic',
    body: '{"source":"stripe"}',
    now: 1_700_000_000_000,
    headers: {
      'stripe-signature':
        't=1700000000,v1=10cb8d324f9a4ecbf75fe5c0d923ed68e3d79ebc0611b28ab6fa79da35815446',
    },
  },
];

const schemes = createSchemes({ googleKeys: () => Promise.resolve({ keys: [] }), now: () => 0 });
const requestOf = (v: Omit<Vector, 'id'>, patch: Partial<SignedRequest> = {}): SignedRequest => ({
  headers: v.headers,
  body: text(v.body),
  secret: v.secret ?? ZERO,
  now: v.now ?? 0,
  url: URL,
  ...patch,
});
const flipped = (body: string) => {
  const bytes = text(body);
  bytes[1] = (bytes[1] ?? 0) ^ 1;
  return bytes;
};

describe('L18 AC 47: signature schemes', () => {
  it.each(VECTORS)(
    'L18 AC 47: $scheme accepts its $origin vector and no changed byte',
    async (v) => {
      expect(await schemes.verify(v.scheme, requestOf(v))).toEqual({ ok: true, deliveryId: v.id });
      expect(await schemes.verify(v.scheme, requestOf(v, { body: flipped(v.body) }))).toEqual({
        ok: false,
        status: 401,
      });
      expect(await schemes.verify(v.scheme, requestOf(v, { secret: 'other' }))).toMatchObject({
        ok: false,
        status: 401,
      });
    },
  );

  it.each(DIGESTS)('L18 AC 47: the recorded digest of $scheme is what is computed', async (v) => {
    const { headers, body, secret, now } = requestOf(v);
    const sent = Object.values(headers).join(' ');
    const prefix = { slack: 'v0:1700000000:', stripe: '1700000000.' }[v.scheme as 'slack'] ?? '';
    expect(sent).toContain(sha(`${prefix}${v.body}`, secret));
    // Signed, and without the id or the time that a real body has.
    expect((await schemes.verify(v.scheme, { headers, body, secret, now, url: URL })).ok).toBe(
      false,
    );
  });

  it('L18 AC 47: gitlab compares its token and needs a delivery id', async () => {
    const send = (headers: Record<string, string>) =>
      schemes.verify('gitlab', { headers, body: text('{}'), secret: 'tok', now: 0, url: URL });
    expect(await send({ 'x-gitlab-token': 'tok', 'x-gitlab-event-uuid': 'u1' })).toEqual({
      ok: true,
      deliveryId: 'u1',
    });
    expect(await send({ 'x-gitlab-token': 'toj', 'x-gitlab-event-uuid': 'u1' })).toMatchObject({
      status: 401,
    });
    expect(await send({ 'x-gitlab-token': 'tok' })).toMatchObject({ status: 400 });
  });

  it('L18 AC 47: a signed time outside its window is refused', async () => {
    for (const v of VECTORS.filter(({ now }) => now !== undefined))
      expect(
        await schemes.verify(v.scheme, requestOf(v, { now: 1_700_000_000_000 + 301_000 })),
      ).toMatchObject({ ok: false, status: 401 });
  });

  it('L18 AC 47: Slack gets its challenge back only when it signed it', async () => {
    const body = '{"type":"url_verification","challenge":"abc"}';
    const send = (signature: string) =>
      schemes.verify('slack', {
        headers: { 'x-slack-signature': signature, 'x-slack-request-timestamp': '1700000000' },
        body: text(body),
        secret: ZERO,
        now: 1_700_000_000_000,
        url: URL,
      });
    expect(await send(`v0=${sha(`v0:1700000000:${body}`)}`)).toEqual({
      ok: true,
      challenge: 'abc',
    });
    expect(await send(`v0=${'0'.repeat(64)}`)).toEqual({ ok: false, status: 401 });
  });

  it("L18 AC 47: a Pub/Sub token must be Google's, for this address and in time", async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    let asked = 0;
    let now = 1_700_000_000_000;
    const google = createSchemes({
      now: () => now,
      googleKeys: () => {
        asked += 1;
        return Promise.resolve({
          keys: [{ kid: 'k1', kty: 'RSA' as const, n: jwk.n ?? '', e: jwk.e ?? '' }],
        });
      },
    });
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = (claims: object = {}, header: object = {}) => {
      const signed = `${part({ alg: 'RS256', kid: 'k1', ...header })}.${part({
        iss: 'https://accounts.google.com',
        aud: URL,
        email: 'push@test.iam',
        email_verified: true,
        iat: 1_700_000_000,
        exp: 1_700_003_600,
        ...claims,
      })}`;
      return `${signed}.${createSign('RSA-SHA256').update(signed).sign(privateKey, 'base64url')}`;
    };
    const send = (jwt: string) =>
      google.verify('gmail-pubsub', {
        headers: { authorization: `Bearer ${jwt}` },
        body: text('{"message":{"messageId":"m1"}}'),
        secret: 'push@test.iam',
        now,
        url: URL,
      });
    expect(await send(token())).toEqual({ ok: true, deliveryId: 'm1' });
    const refused = [
      token({ aud: 'https://other.test' }),
      token({ exp: 1_699_999_000 }),
      token({ email: 'other@test.iam' }),
      token({ iss: 'https://evil.test' }),
      token({}, { kid: 'k2' }),
      token({}, { alg: 'none' }),
      `${token().slice(0, -8)}AAAAAAAA`,
      'nonsense',
    ];
    for (const jwt of refused) expect(await send(jwt)).toEqual({ ok: false, status: 401 });
    expect(asked).toBe(1);
    now += 3_599_000;
    await send(token({ exp: 1_800_000_000 }));
    expect(asked).toBe(1);
    now += 2_000;
    await send(token({ exp: 1_800_000_000 }));
    expect(asked).toBe(2);
  });

  it('L18 AC 47: a scheme that nobody wrote accepts nothing', async () => {
    expect(
      await schemes.verify('zoom', { headers: {}, body: text('{}'), secret: '', now: 0, url: URL }),
    ).toEqual({ ok: false, status: 401 });
  });
});

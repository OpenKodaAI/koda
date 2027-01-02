import { createHmac } from 'node:crypto';
import { it } from 'vitest';
import * as z from 'zod';
import type { SubscriptionScheme } from '@koda/contracts/entities/event-sources';
import { createIntegrationCatalogue } from '../../src/core/integrations/catalogue';
import { eventFixture, NOW } from '../../src/core/integrations/events/fixture';
import { fixture } from '../../src/core/integrations/native/fixture';
import { envelopeOf } from '../../src/core/work/intake/envelope';
import { createSchemes, type Headers } from '../../src/core/work/intake/schemes';
import { answerLater, damaged, expect, fc, holds, textWith } from './support';

/** What a vendor sends or answers: webhooks (L18 §5.5, §5.7) and the connectors (L16 §5.12). */

const SECRET = 'signing-secret';
const schemes = createSchemes({
  googleKeys: () => Promise.resolve({ keys: [], until: 0 } as never),
  now: () => NOW,
});
const digest = (text: string | Uint8Array, prefix = '') =>
  createHmac('sha256', SECRET).update(prefix).update(text).digest('hex');
const seconds = Math.floor(NOW / 1_000);

/** The headers that each vendor sends with a body, and the body with what must be in it. */
const VENDORS: Partial<
  Record<SubscriptionScheme, (body: Record<string, unknown>, id: string) => [Headers, string]>
> = {
  stripe(body, id) {
    const text = JSON.stringify({ ...body, id });
    return [{ 'stripe-signature': `t=${seconds},v1=${digest(text, `${seconds}.`)}` }, text];
  },
  linear(body, id) {
    const text = JSON.stringify({ ...body, webhookTimestamp: NOW });
    return [{ 'linear-signature': digest(text), 'linear-delivery': id }, text];
  },
  slack(body, id) {
    const { type: _, ...rest } = body;
    const text = JSON.stringify({ ...rest, event_id: id });
    const headers = {
      'x-slack-request-timestamp': String(seconds),
      'x-slack-signature': `v0=${digest(text, `v0:${seconds}:`)}`,
    };
    return [headers, text];
  },
  sentry(body, id) {
    const text = JSON.stringify(body);
    return [{ 'sentry-hook-signature': digest(text), 'request-id': id }, text];
  },
  jira(body, id) {
    const text = JSON.stringify(body);
    const headers = {
      'x-hub-signature': `sha256=${digest(text)}`,
      'x-atlassian-webhook-identifier': id,
    };
    return [headers, text];
  },
  bitbucket(body, id) {
    const text = JSON.stringify(body);
    return [{ 'x-hub-signature': `sha256=${digest(text)}`, 'x-request-uuid': id }, text];
  },
};
const vendor = fc.constantFrom(...(Object.keys(VENDORS) as SubscriptionScheme[]));
const name = fc.stringMatching(/^[\x21-\x7e]{1,40}$/);
const object = fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 2 }), { maxKeys: 4 });
const url = 'https://koda.test/events/token';

it('webhooks: a signed delivery is taken by its id, and with any other byte it is refused', async () => {
  const signed = fc
    .tuple(vendor, object, name)
    .map(([scheme, body, id]) => ({ scheme, id, sent: VENDORS[scheme]?.(body, id) ?? [{}, ''] }))
    .chain((one) => {
      const bytes = new TextEncoder().encode(one.sent[1]);
      return fc.record({
        ...{ scheme: fc.constant(one.scheme), id: fc.constant(one.id) },
        ...{ headers: fc.constant(one.sent[0]), bytes: fc.constant(bytes), other: damaged(bytes) },
      });
    });
  await holds(
    fc.property(signed, async ({ scheme, id, headers, bytes, other }) => {
      const request = { headers, secret: SECRET, now: NOW, url };
      expect(await schemes.verify(scheme, { ...request, body: bytes })).toEqual({
        ok: true,
        deliveryId: id,
      });
      expect(await schemes.verify(scheme, { ...request, body: other })).toMatchObject({
        ok: false,
        status: 401,
      });
    }),
  );
});

it('webhooks: any headers and any body get a verdict, and without the secret it is no', async () => {
  const known = ['github', 'gitlab', 'whatsapp', 'gmail-pubsub', ...Object.keys(VENDORS)] as const;
  const value = textWith(['sha256=', 'v0=', 'v1=', 't=1', ',', '0'.repeat(64), 'Bearer ', 'a.b.c']);
  const names = [
    ...['stripe-signature', 'linear-signature', 'x-slack-signature', 'x-slack-request-timestamp'],
    ...['x-hub-signature', 'x-hub-signature-256', 'x-gitlab-token', 'authorization'],
    ...['sentry-hook-signature', 'x-github-delivery', 'x-gitlab-event-uuid'],
  ];
  await holds(
    fc.property(
      fc.constantFrom(...known),
      fc.dictionary(fc.constantFrom(...names), value),
      fc.uint8Array({ maxLength: 60 }),
      async (scheme, headers, body) => {
        const verdict = await schemes.verify(scheme as SubscriptionScheme, {
          ...{ headers, body, secret: SECRET, now: NOW, url },
        });
        expect(verdict.ok).toBe(false);
      },
    ),
  );
});

/** A value that a vendor may have put where another was expected. */
const odd = fc.oneof(
  fc.jsonValue({ maxDepth: 1 }),
  fc.constantFrom(-1, 1e15, 1e300, '9999999999999999.9', '2026-13-45T00:00:00Z', '', null),
);
/** Objects with the field names of the vendors, each with a right or an odd value. */
const like = (right: Record<string, unknown>) =>
  fc.record(
    Object.fromEntries(
      Object.entries(right).map(([key, value]) => [
        key,
        fc.oneof({ weight: 6, arbitrary: fc.constant(value) }, { weight: 1, arbitrary: odd }),
      ]),
    ),
    { requiredKeys: [] },
  );
const time = new Date(NOW).toISOString();
const linearIssue = { id: 'i1', title: 'One', createdAt: time, updatedAt: time };
const BODIES = {
  stripe: fc
    .tuple(
      like({ id: 'evt_1', type: 'charge.refunded', created: seconds, livemode: true }),
      like({ id: 'ch_1', object: 'charge', status: 'open', customer: 'cus_1', amount: 1 }),
    )
    .map(([event, inside]) => ({ ...event, data: { object: inside } })),
  slack: fc
    .tuple(
      like({ type: 'event_callback', event_id: 'Ev1' }),
      like({ type: 'message', channel: 'C1', user: 'U1', text: 'Hello', ts: `${seconds}.000100` }),
    )
    .map(([body, event]) => ({ ...body, event })),
  sentry: fc
    .tuple(
      like({ action: 'created' }),
      like({
        ...{ id: '1', title: 'Error', status: 'unresolved', firstSeen: time, lastSeen: time },
        ...{ level: 'error', permalink: 'https://sentry.test/1', project: { slug: 'web' } },
      }),
    )
    .map(([body, issue]) => ({ ...body, data: { issue } })),
  linear: fc
    .tuple(
      like({ action: 'create', type: 'Comment', updatedFrom: { updatedAt: time } }),
      like({ ...linearIssue, body: 'Hello', issueId: 'i1', issue: { ...linearIssue, team: {} } }),
    )
    .map(([body, data]) => ({ ...body, data })),
} as const;

it.each(Object.keys(BODIES) as (keyof typeof BODIES)[])(
  'webhooks: whatever is in a signed body of %s, its events can be stored',
  async (source) => {
    const { ingest } = eventFixture(source, () => new Response(null, { status: 404 }));
    await holds(
      fc.property(fc.oneof(BODIES[source], fc.jsonValue()), async (body) => {
        const answer = await answerLater(() => ingest(body));
        for (const event of 'value' in answer ? answer.value : [])
          envelopeOf(event, {
            ...{ source, accountId: 'acc_1', name: 'any', observedAt: NOW, createdByKoda: false },
          });
      }),
    );
  },
);

/** fast-check writes no text for a pattern that looks ahead. The fixed ones stand for it. */
function matching(pattern: string): fc.Arbitrary<string> {
  return pattern.includes('(?') ? fc.constant('name-1') : fc.stringMatching(new RegExp(pattern));
}

/** Values for the schema of a tool, from its JSON Schema. */
function argument(schema: Record<string, unknown>): fc.Arbitrary<unknown> {
  const { type, properties = {}, required = [], items, anyOf, pattern, format } = schema;
  if ('const' in schema) return fc.constant(schema['const']);
  if (Array.isArray(schema['enum'])) return fc.constantFrom(...(schema['enum'] as unknown[]));
  if (Array.isArray(anyOf)) return fc.oneof(...(anyOf as Record<string, unknown>[]).map(argument));
  if (type === 'object')
    return fc.record(
      Object.fromEntries(
        Object.entries(properties as Record<string, Record<string, unknown>>).map(([key, one]) => [
          key,
          argument(one),
        ]),
      ),
      { requiredKeys: required as string[] },
    );
  if (type === 'array')
    return fc.array(argument((items ?? {}) as Record<string, unknown>), {
      ...{ minLength: Number(schema['minItems'] ?? 0), maxLength: 3 },
    });
  if (type === 'integer' || type === 'number') return fc.integer({ min: 1, max: 50 });
  if (type === 'boolean') return fc.boolean();
  if (format === 'date-time') return fc.constant(time);
  if (format === 'date') return fc.constant(time.slice(0, 10));
  if (format === 'email') return fc.constant('ada@example.com');
  if (format === 'uri') return fc.constant('https://example.com/a');
  if (typeof pattern === 'string')
    return fc.oneof(fc.constantFrom('1', 'main', 'a/b', '0123456789abcdef'), matching(pattern));
  return fc.constantFrom('text', '1', 'a/b', 'a.txt');
}

const catalogue = createIntegrationCatalogue();
const { native } = fixture([]);
const CONNECTORS = catalogue
  .entries()
  .map(({ id }) => id)
  .filter((id) => native.definitions(id).length > 0);

const NAMES = [
  ...[
    'id',
    'items',
    'data',
    'ok',
    'result',
    'messages',
    'meetings',
    'name',
    'type',
    'url',
    'value',
  ],
  ...[
    'files',
    'content',
    'encoding',
    'title',
    'state',
    'status',
    'user',
    'error',
    'code',
    'values',
  ],
  ...['nextPageToken', 'next_page_token', 'has_more', 'cursor', 'entries', 'payload', 'headers'],
];
const vendorJson = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    ...[fc.constantFrom('text', '1', 'base64', 'https://example.com/a', time), fc.nat(9), odd],
    ...[fc.boolean(), fc.array(tie('value'), { maxLength: 3 })],
    fc.dictionary(fc.constantFrom(...NAMES), tie('value'), { maxKeys: 6 }),
  ),
})).value;
/** No status after which the connector waits and asks again: the clock of the case stands. */
const reply = fc.record({
  status: fc.constantFrom(200, 200, 200, 201, 301, 400, 401, 403, 404, 409, 422),
  text: fc.oneof(
    { weight: 6, arbitrary: vendorJson.map((one) => JSON.stringify(one)) },
    { weight: 1, arbitrary: fc.string({ unit: 'binary' }) },
  ),
  headers: fc.dictionary(
    fc.constantFrom('location', 'link', 'content-type', 'x-ratelimit-remaining'),
    fc.constantFrom('https://example.com/b', '<https://example.com>; rel="next"', 'text/html', '0'),
  ),
});

it('connectors: every tool answers any reply of its vendor with a result or a code', async () => {
  expect(CONNECTORS.length).toBeGreaterThan(10);
  const call = fc
    .constantFrom(...CONNECTORS)
    .chain((id) => fc.tuple(fc.constant(id), fc.constantFrom(...native.definitions(id))))
    .chain(([id, tool]) => {
      const schema = z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' });
      return fc.record({
        ...{ id: fc.constant(id), tool: fc.constant(tool.name), args: argument(schema) },
        ...{ methodIndex: fc.nat(2), replies: fc.array(reply, { maxLength: 4 }) },
      });
    });
  const reached = new Set<string>();
  await holds(
    fc.property(call, async ({ id, tool, args, methodIndex, replies }) => {
      const one = fixture(
        replies.map(({ status, text, headers }) => new Response(text, { status, headers })),
      );
      const context = { integrationId: id, methodIndex, accountId: 'acc_1', token: '1:synthetic' };
      const answer = await answerLater(() => {
        const work = one.native.execute(context, tool, args);
        return replies.length === 0 ? Promise.race([work, Promise.resolve(null)]) : work;
      });
      if (one.requests.length > 0) reached.add(id);
      // The connector gives this code to every error that it did not expect. A request after the last
      // reply gets a failure of the vendor, which has the same code.
      if ('code' in answer && one.requests.length <= replies.length)
        expect(answer.code).not.toBe('net.unreachable');
    }),
    3_000,
  );
  expect(reached.size).toBeGreaterThan(10);
});

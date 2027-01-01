import * as z from 'zod';
import type { EventSource, SourceDefinition, VendorEvent } from '../../work/intake';
import { KodaError } from '../../kernel';
import { malformed, send, withApi, type VendorRequest } from './http';
import type { AccountEventDeps } from './ports';

/** Events of a Stripe account (L18 §5.7.1). */

export const STRIPE = 'https://api.stripe.com';
const RESOURCE = 'stripe-account';
const PAGE = 100;
const PAGES = 50;
const DAY = 86_400_000;
/** Stripe takes this many types in one request. */
const TYPES = 20;

const EventSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  /** In seconds. A larger number is no time that JavaScript knows. */
  created: z.number().min(0).max(1e12),
  livemode: z.boolean().optional(),
  data: z.object({ object: z.looseObject({ id: z.string().optional() }) }),
});
const ListSchema = z.object({ data: z.array(EventSchema), has_more: z.boolean() });
const HookSchema = z.object({ id: z.string(), url: z.string(), secret: z.string().optional() });

const word = (value: unknown) => (typeof value === 'string' ? value : null);
const amount = (value: unknown) => (typeof value === 'number' ? value : null);

/** `<event id>:<its time in seconds>`, empty for an account without events. */
const positionOf = ({ id, created }: { id: string; created: number }) => `${id}:${created}`;

function received(event: z.infer<typeof EventSchema>): VendorEvent {
  const { object } = event.data;
  const customer = word(object['customer']);
  return {
    kind: 'occurrence',
    event: event.type,
    key: `evt:${event.id}`,
    occurredAt: event.created * 1_000,
    actor: null,
    resource: RESOURCE,
    item: { kind: word(object['object']) ?? 'object', id: object.id ?? event.id },
    thread: customer,
    title: event.type,
    fields: {
      status: word(object['status']),
      customer,
      currency: word(object['currency']),
      amount: amount(object['amount_due'] ?? object['amount']),
      live: event.livemode ?? null,
    },
    raw: event,
  };
}

export function stripeSource(deps: AccountEventDeps): SourceDefinition {
  function call(
    accountId: string,
    signal: AbortSignal,
    request: Omit<VendorRequest, 'origin' | 'headers' | 'secret' | 'signal'>,
    allow?: readonly number[],
  ) {
    const secret = deps.credentials.api('stripe', accountId, STRIPE);
    return withApi(() =>
      send(
        deps,
        {
          ...request,
          origin: STRIPE,
          headers: { authorization: `Bearer ${secret}` },
          secret,
          signal,
        },
        allow,
      ),
    );
  }
  async function list(
    accountId: string,
    signal: AbortSignal,
    query: readonly (readonly [string, string])[],
  ) {
    const answer = await call(accountId, signal, { path: '/v1/events', query }, [400, 404]);
    // The event of the cursor is older than the thirty days that Stripe keeps.
    if (answer.status !== 200) return null;
    const parsed = ListSchema.safeParse(answer.data);
    if (!parsed.success) throw malformed();
    return parsed.data;
  }
  async function newest(accountId: string, signal: AbortSignal): Promise<string> {
    const page = await list(accountId, signal, [['limit', '1']]);
    if (!page) throw malformed();
    return page.data[0] ? positionOf(page.data[0]) : '';
  }

  const hookForm = (url: string, events: readonly string[]) => [
    ['url', url] as const,
    ...(events.length > 0 ? events : ['*']).map((name) => ['enabled_events[]', name] as const),
  ];
  const hookPath = (id: string) => `/v1/webhook_endpoints/${encodeURIComponent(id)}`;

  /** A new endpoint tells its secret once. One whose answer was lost is of no use to anybody. */
  async function discard(accountId: string, signal: AbortSignal, url: string): Promise<void> {
    const { data } = await call(accountId, signal, {
      path: '/v1/webhook_endpoints',
      query: [['limit', '100']],
    });
    const found = z.object({ data: z.array(HookSchema) }).safeParse(data).data?.data ?? [];
    for (const hook of found)
      if (hook.url === url)
        await call(accountId, signal, { path: hookPath(hook.id), method: 'DELETE' });
  }

  const adapter: EventSource = {
    async poll({ accountId }, cursor, signal, { events: wanted }) {
      if (cursor === null)
        return { events: [], cursor: await newest(accountId, signal), nextPollAt: 0 };
      const [from = '', at = '0'] = cursor.split(':');
      const types =
        wanted.size <= TYPES ? [...wanted].map((name) => ['types[]', name] as const) : [];
      // Stripe forgets an event after thirty days. Without news of the wanted types the position
      // would get that old, so it moves on, to where it was before this look.
      const old = from !== '' && deps.clock.now() - Number(at) * 1_000 > DAY;
      const fallback = old ? await newest(accountId, signal) : cursor;
      const found: z.infer<typeof EventSchema>[] = [];
      let before = from;
      let after: string | undefined;
      for (let page = 0; page < PAGES; page += 1) {
        const part = await list(accountId, signal, [
          ['limit', String(PAGE)],
          ...types,
          // An account without any event had no position yet, so all of its events are new.
          ...(from !== ''
            ? [['ending_before', before] as const]
            : after === undefined
              ? []
              : [['starting_after', after] as const]),
        ]);
        if (!part)
          return { events: [], cursor: await newest(accountId, signal), nextPollAt: 0, gap: true };
        // Each page is newest first. Going forward it holds what follows the position.
        const events = part.data.toReversed();
        if (from !== '') found.push(...events);
        else found.unshift(...events);
        before = part.data[0]?.id ?? before;
        after = part.data.at(-1)?.id;
        if (!part.has_more || part.data.length === 0) break;
      }
      const last = found.at(-1);
      return {
        events: found.map(received),
        cursor: last ? positionOf(last) : fallback,
        nextPollAt: 0,
      };
    },
    ingest(_resource, { body }) {
      const event = EventSchema.safeParse(body);
      return Promise.resolve(event.success ? [received(event.data)] : []);
    },
    async registerHook({ accountId }, { url, events }, signal) {
      try {
        const { data } = await call(accountId, signal, {
          path: '/v1/webhook_endpoints',
          method: 'POST',
          form: hookForm(url, events),
        });
        const made = HookSchema.safeParse(data);
        if (!made.success || made.data.secret === undefined) throw malformed();
        return { vendorHookId: made.data.id, secret: made.data.secret };
      } catch (error) {
        if (error instanceof KodaError && error.code.startsWith('net.'))
          await discard(accountId, signal, url).catch(() => undefined);
        throw error;
      }
    },
    async updateHook({ accountId }, { vendorHookId, url, events }, signal) {
      await call(accountId, signal, {
        path: hookPath(vendorHookId),
        method: 'POST',
        form: hookForm(url, events),
      });
    },
    async removeHook({ accountId }, vendorHookId, signal) {
      // 404: it is gone already.
      await call(accountId, signal, { path: hookPath(vendorHookId), method: 'DELETE' }, [404]);
    },
  };

  const fields = ['status', 'customer', 'currency', 'amount', 'live'];
  return {
    source: 'stripe',
    events: [
      { name: 'invoice.payment_failed', fields, scope: null },
      { name: 'customer.subscription.deleted', fields, scope: null },
    ],
    anyEvent: true,
    paths: { poll: true, webhook: true },
    adapter,
    needs: (accountId) => (deps.credentials.hasApi(accountId) ? undefined : 'api-credential'),
    resources: () => [RESOURCE],
    webhook: { scheme: 'stripe', recorded: true, secret: 'vendor', koda: true },
  };
}

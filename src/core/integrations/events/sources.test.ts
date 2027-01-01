import { expect, it } from 'vitest';
import { at, eventFixture, NOW, told } from './fixture';

const seconds = (minutes: number) => NOW / 1_000 + minutes * 60;

function stripe() {
  const made = (n: number, type = 'invoice.payment_failed') => ({
    id: `evt_${n}`,
    type,
    created: seconds(n),
    livemode: true,
    data: {
      object: {
        id: `in_${n}`,
        object: 'invoice',
        status: 'open',
        customer: 'cus_1',
        amount_due: 500,
      },
    },
  });
  const vendor = {
    events: [made(-2), made(-1)],
    hooks: new Map<string, string>(),
    page: 100,
    lose: false,
  };
  const f = eventFixture('stripe', async (request, url) => {
    const query = url.searchParams;
    const [, id] = /webhook_endpoints\/(\w+)$/.exec(url.pathname) ?? [];
    if (url.pathname.startsWith('/v1/webhook_endpoints')) {
      if (request.method === 'GET')
        return { data: [...vendor.hooks].map(([key, value]) => ({ id: key, url: value })) };
      if (request.method === 'DELETE') {
        if (!vendor.hooks.delete(id ?? '')) return new Response(null, { status: 404 });
        return { deleted: true };
      }
      const hook = id ?? `we_${vendor.hooks.size + 1}`;
      vendor.hooks.set(hook, new URLSearchParams(await request.text()).get('url') ?? '');
      if (vendor.lose) {
        vendor.lose = false;
        throw new Error('connection reset');
      }
      return { id: hook, url: vendor.hooks.get(hook), secret: 'whsec_of_the_vendor' };
    }
    const types = query.getAll('types[]');
    const limit = Math.min(Number(query.get('limit')), vendor.page);
    const newestFirst = vendor.events.toReversed();
    const before = query.get('ending_before');
    const after = query.get('starting_after');
    if (before !== null && !newestFirst.some((event) => event.id === before))
      return new Response(null, { status: 404 });
    const place = newestFirst.findIndex((event) => event.id === (before ?? after));
    const range =
      before !== null
        ? newestFirst.slice(0, place)
        : after !== null
          ? newestFirst.slice(place + 1)
          : newestFirst;
    const all = range.filter(({ type }) => types.length === 0 || types.includes(type));
    return {
      data: before !== null ? all.slice(-limit) : all.slice(0, limit),
      has_more: all.length > limit,
    };
  });
  return { ...f, vendor, made };
}

it('L18 AC 45: Stripe has the same key on both paths, and all pages come in order', async () => {
  const x = stripe();
  const wanted = { events: ['invoice.payment_failed'] };
  const first = await x.poll(null, wanted);
  expect(first).toMatchObject({ events: [], cursor: `evt_-1:${seconds(-1)}` });
  x.vendor.page = 2;
  x.vendor.events.push(x.made(1), x.made(2, 'charge.refunded'), x.made(3), x.made(4), x.made(5));
  const next = await x.poll(first.cursor, wanted);
  expect(next.events.map((event) => event.item.id)).toEqual(['in_1', 'in_3', 'in_4', 'in_5']);
  const [delivered] = await x.ingest(x.made(1));
  expect(delivered).toEqual(next.events[0]);
  expect(delivered).toMatchObject({ key: 'evt:evt_1', fields: { customer: 'cus_1', amount: 500 } });
  expect((await x.poll(next.cursor, wanted)).events).toEqual([]);
});

it('L18 §5.7.2: an account without events starts at its first one, and a quiet one never gets too old', async () => {
  const x = stripe();
  x.vendor.events = [];
  const first = await x.poll(null);
  x.vendor.page = 1;
  x.vendor.events = [x.made(1), x.made(2), x.made(3)];
  const next = await x.poll(first.cursor);
  expect(next.events.map((event) => event.item.id)).toEqual(['in_1', 'in_2', 'in_3']);
  // Two days with events of other types only.
  x.clock.advance(2 * 86_400_000);
  x.vendor.events.push(x.made(2_000, 'charge.refunded'));
  const quiet = await x.poll(next.cursor, { events: ['invoice.payment_failed'] });
  expect(quiet).toMatchObject({ events: [], cursor: `evt_2000:${seconds(2_000)}` });
  x.vendor.events = [x.made(9_000)];
  expect(await x.poll(quiet.cursor)).toMatchObject({ events: [], gap: true });
});

it('L18 §5.16: Stripe makes the secret of its webhook, and one whose answer was lost is removed', async () => {
  const x = stripe();
  const watched = { source: 'stripe', accountId: 'acc_1', resource: 'stripe-account' };
  const hook = { url: 'https://t.example/events/a', secretRef: '', events: ['a.b'] };
  x.vendor.lose = true;
  await expect(x.adapter.registerHook?.(watched, hook, x.signal)).rejects.toMatchObject({
    code: 'net.unreachable',
  });
  expect(x.vendor.hooks.size).toBe(0);
  const made = await x.adapter.registerHook?.(watched, hook, x.signal);
  expect(made).toEqual({ vendorHookId: 'we_1', secret: 'whsec_of_the_vendor' });
  const moved = { ...hook, vendorHookId: 'we_1', url: 'https://t.example/events/b' };
  await x.adapter.updateHook?.(watched, moved, x.signal);
  expect(x.vendor.hooks.get('we_1')).toBe(moved.url);
  await x.adapter.removeHook?.(watched, 'we_1', x.signal);
  // Gone already: that is what was asked.
  await x.adapter.removeHook?.(watched, 'we_1', x.signal);
});

function sentry() {
  const issue = (id: string, patch: object = {}) => ({
    id,
    shortId: `WEB-${id}`,
    title: `Error ${id}`,
    status: 'unresolved',
    level: 'error',
    permalink: `https://acme.sentry.io/issues/${id}/`,
    firstSeen: at(-600),
    lastSeen: at(-60),
    project: { slug: 'web' },
    ...patch,
  });
  const vendor = { pages: [[issue('1')]] as object[][] };
  const f = eventFixture('sentry', (_request, url) => {
    if (url.pathname === '/api/0/organizations/') return [{ slug: 'acme' }];
    const single = /issues\/(\d+)\/$/.exec(url.pathname)?.[1];
    const all = vendor.pages.flat() as { id: string }[];
    if (single) return all.find(({ id }) => id === single) ?? {};
    const page = Number(/0:(\d+):0/.exec(url.searchParams.get('cursor') ?? '')?.[1] ?? 0);
    const more = page + 1 < vendor.pages.length;
    return Response.json(vendor.pages[page], {
      headers: {
        date: new Date(NOW).toUTCString(),
        link: `<https://sentry.io/x>; rel="previous"; results="false"; cursor="0:0:1", <https://sentry.io/x>; rel="next"; results="${more}"; cursor="0:${page + 1}:0"`,
      },
    });
  });
  return { ...f, vendor, issue };
}

it('L18 §5.7.1: Sentry tells a new issue, and the state of the others without a version', async () => {
  const x = sentry();
  const first = await x.poll(null);
  expect(first.events).toMatchObject([
    { kind: 'item', resource: 'sentry-organization:acme', version: null },
  ]);
  x.vendor.pages = [
    [x.issue('2', { firstSeen: at(1), lastSeen: at(1) })],
    [x.issue('1', { status: 'resolved' })],
  ];
  const next = await x.poll(first.cursor);
  expect(told(next.events)).toEqual(['issue.created']);
  expect(next.events.at(-1)).toMatchObject({ item: { id: '1' }, state: { status: 'resolved' } });
  expect(x.requests.at(-1)?.url.searchParams.get('query')).toBe('');
  const resource = { source: 'sentry', accountId: 'acc_1', resource: 'sentry-organization:acme' };
  expect(await x.adapter.read?.(resource, '1', x.signal)).toMatchObject({
    state: { status: 'resolved' },
  });
  const { changed } = x.definition;
  expect(changed?.({ field: 'status', from: 'resolved', to: 'unresolved' })).toBe(
    'issue.regressed',
  );
  expect(changed?.({ field: 'status', from: 'unresolved', to: 'resolved' })).toBe('issue.resolved');
  expect(changed?.({ field: 'status', from: 'unresolved', to: 'ignored' })).toBeNull();
});

it('L18 §5.7.1: Slack tells a message, and a mention of the connected person as well', async () => {
  const on = 'slack-channel:C1';
  const ts = (minutes: number) => `${seconds(minutes)}.000100`;
  const messages: object[] = [{ type: 'message', user: 'U1', text: 'old', ts: ts(-5) }];
  let refused: string | null = null;
  const x = eventFixture('slack', (_request, url) => {
    if (refused !== null) return { ok: false, error: refused };
    if (url.pathname.endsWith('auth.test')) return { ok: true, user_id: 'UME' };
    const oldest = Number(url.searchParams.get('oldest') ?? 0);
    return {
      ok: true,
      messages: messages.filter((message) => Number((message as { ts: string }).ts) > oldest),
    };
  });
  const first = await x.poll(null, { on });
  expect(first).toMatchObject({ events: [], cursor: ts(-5) });
  messages.unshift(
    { type: 'message', subtype: 'channel_join', user: 'U2', ts: ts(3) },
    { type: 'message', user: 'U2', text: 'hi <@UME>', ts: ts(2), thread_ts: ts(1) },
    { type: 'message', user: 'U1', text: 'plain', ts: ts(1) },
  );
  const next = await x.poll(first.cursor, { on });
  expect(next.cursor).toBe(ts(3));
  expect(next.events).toMatchObject([
    { event: 'message.channels', thread: `C1:${ts(1)}`, actor: { id: 'U1' } },
    { event: 'message.channels', key: `msg:C1:${ts(2)}`, thread: `C1:${ts(1)}` },
    { event: 'app_mention', key: `msg:C1:${ts(2)}:mention` },
  ]);
  const event = { type: 'app_mention', channel: 'C1', user: 'U2', text: 'hi <@UME>', ts: ts(2) };
  expect(await x.ingest({ type: 'event_callback', event })).toMatchObject([
    { event: 'app_mention', key: `msg:C1:${ts(2)}:mention` },
  ]);
  refused = 'token_revoked';
  await expect(x.poll(next.cursor, { on })).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  expect(x.rejected).toEqual(['acc_1']);
  // Slack needs a channel. A trigger without one would watch nothing.
  expect(x.definition.resources?.('acc_1', 'app_mention', null)).toEqual([]);
});

function gmail() {
  const mail = (id: string, from: string) => ({
    id,
    threadId: `t-${id}`,
    labelIds: ['INBOX'],
    internalDate: String(NOW),
    payload: {
      headers: [
        { name: 'From', value: from },
        { name: 'Subject', value: `Mail ${id}` },
      ],
    },
  });
  const vendor = {
    historyId: '100',
    lost: false,
    added: [] as string[],
    mails: [mail('m1', 'Ada <ada@example.com>'), mail('m2', 'bob@example.com')],
  };
  const f = eventFixture('gmail', (_request, url) => {
    const path = url.pathname.replace('/gmail/v1/users/me', '');
    if (path === '/profile') return { emailAddress: 'Me@example.com', historyId: vendor.historyId };
    if (path === '/history') {
      if (vendor.lost) return new Response(null, { status: 404 });
      const page = Number(url.searchParams.get('pageToken') ?? 0);
      const id = vendor.added[page];
      return {
        historyId: vendor.historyId,
        history: id === undefined ? [] : [{ messagesAdded: [{ message: { id } }] }],
        ...(page + 1 < vendor.added.length ? { nextPageToken: String(page + 1) } : {}),
      };
    }
    if (path === '/messages') return { messages: [{ id: 'm2' }] };
    const found = vendor.mails.find(({ id }) => path === `/messages/${id}`);
    return found ?? new Response(null, { status: 404 });
  });
  return { ...f, vendor };
}

it('L18 §5.7.1: Gmail reads the whole history, asks for the searches and skips deleted mail', async () => {
  const x = gmail();
  const first = await x.poll(null);
  expect(first).toMatchObject({ events: [], cursor: '100' });
  expect(x.actors.get('acc_1')).toBe('me@example.com');
  x.vendor.added = ['m1', 'gone', 'm2'];
  x.vendor.historyId = '120';
  const next = await x.poll(first.cursor, { queries: ['from:bob'] });
  expect(next.cursor).toBe('120');
  expect(next.events).toMatchObject([
    {
      key: 'msg:INBOX:m1',
      thread: 't-m1',
      title: 'Mail m1',
      actor: { id: 'ada@example.com' },
      fields: { from: 'ada@example.com', query: [] },
    },
    { key: 'msg:INBOX:m2', fields: { query: ['from:bob'] } },
  ]);
  expect(next.events[0]?.resource).toBe('gmail-label:INBOX');
});

it('L18 AC 49: a history that Gmail no longer has starts the position anew and tells nothing', async () => {
  const x = gmail();
  x.vendor.lost = true;
  x.vendor.historyId = '900';
  expect(await x.poll('100')).toMatchObject({ events: [], cursor: '900', gap: true });
});

it('every request goes to the one host of its vendor and carries the token only in a header', async () => {
  for (const x of [stripe(), sentry(), gmail()]) {
    await x.poll(null);
    for (const { url, request, policy } of x.requests) {
      expect(policy).toEqual({ kind: 'integration', origins: [url.origin] });
      expect(url.href).not.toContain('synthetic-token');
      expect(request.headers.get('authorization')).toContain('synthetic-token');
      expect(request.redirect).toBe('manual');
    }
  }
});

it('L18 AC 64: only Sentry tells changes from the second look at an item on', () => {
  const { sources } = eventFixture('sentry', () => ({}));
  const marked = sources.filter(
    ({ changesFromSecondObservation }) => changesFromSecondObservation === true,
  );
  expect(marked.map(({ source }) => source)).toEqual(['sentry']);
});

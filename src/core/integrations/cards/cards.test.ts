import { ServiceBlockSchema } from '@koda/contracts/entities/service-card';
import { describe, expect, it } from 'vitest';
import { actionsFor, buildCard, picturesOf, planAction, type CardInput } from './index';
import { createIntegrationCatalogue } from '../catalogue';

const all = () => true;
function card(
  integrationId: string,
  tool: string,
  value: unknown,
  args: CardInput['args'] = {},
): NonNullable<ReturnType<typeof buildCard>> {
  const built = buildCard({
    integrationId,
    accountId: 'acc_1',
    tool,
    args,
    value,
    toolCallId: 'stp_1',
  });
  if (!built) throw new Error('no card');
  expect(ServiceBlockSchema.safeParse(built).error).toBeUndefined();
  return built;
}
const text = (value: unknown) => [
  { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
];

describe('the card of a service (L08 §9.4)', () => {
  it('shows who a mail is from, and can answer and archive it', () => {
    const { items, outcome } = card('gmail', 'search_threads', {
      threads: [
        {
          id: 't1',
          snippet: 'Segue a proposta revisada.',
          subject: 'Proposta',
          from: '"Ana Souza" <ana@example.com>',
          replyTo: 'ana@example.com',
          messageId: '<m1@example.com>',
          date: 'Fri, 1 Jan 2027 10:00:00 +0000',
          unread: true,
        },
      ],
    });
    expect(outcome).toBe('found');
    expect(items[0]).toMatchObject({
      kind: 'message',
      ref: 't1',
      title: 'Proposta',
      text: 'Segue a proposta revisada.',
      people: [{ name: 'Ana Souza', role: 'from' }],
      at: '2027-01-01T10:00:00.000Z',
      unread: true,
      url: 'https://mail.google.com/mail/#all/t1',
    });
    const item = items[0]!;
    expect(actionsFor('gmail', item, all)).toEqual(['reply', 'archive']);
    expect(planAction('gmail', item, 'reply', 'Obrigado!', all)).toMatchObject({
      tool: 'reply',
      args: {
        to: ['ana@example.com'],
        subject: 'Re: Proposta',
        body: 'Obrigado!',
        threadId: 't1',
        messageId: '<m1@example.com>',
      },
    });
    expect(planAction('gmail', item, 'archive', undefined, all)?.args).toEqual({ threadId: 't1' });
  });

  it('sends a draft exactly as it was written', () => {
    const body = 'Oi,\n\n\n\nsegue.  ';
    const args = { to: ['a@example.com', 'b@example.com'], subject: 'Olá', body };
    const { items } = card('gmail', 'create_draft', { id: 'd1' }, args);
    expect(items[0]?.people).toEqual([
      { name: 'a@example.com', role: 'to' },
      { name: 'b@example.com', role: 'to' },
    ]);
    expect(planAction('gmail', items[0]!, 'send', undefined, all)?.args).toEqual({
      draftId: 'd1',
      ...args,
    });
  });

  it('does not offer to send a draft that is too long to keep', () => {
    const args = { to: ['a@example.com'], subject: 'x', body: 'a'.repeat(4_001) };
    const { items } = card('gmail', 'create_draft', { id: 'd1' }, args);
    expect(actionsFor('gmail', items[0]!, all)).toEqual([]);
  });

  it('shows when and where an event is, not when it was changed', () => {
    const { items } = card(
      'google-calendar',
      'list_events',
      {
        items: [
          {
            id: 'e1',
            status: 'confirmed',
            summary: 'Revisão',
            updated: '2026-12-01T00:00:00Z',
            start: { dateTime: '2027-01-05T10:00:00-03:00' },
            end: { dateTime: '2027-01-05T11:00:00-03:00' },
            hangoutLink: 'https://meet.google.com/abc',
            location: 'Sala 2',
            attendees: [{ email: 'ana@example.com', displayName: 'Ana' }],
          },
          { id: 'e2', status: 'confirmed', summary: 'Feriado', start: { date: '2027-01-06' } },
        ],
      },
      { calendar: 'primary' },
    );
    expect(items[0]).toMatchObject({
      at: '2027-01-05T13:00:00.000Z',
      until: '2027-01-05T14:00:00.000Z',
      joinUrl: 'https://meet.google.com/abc',
      location: 'Sala 2',
      data: { calendar: 'primary' },
    });
    expect(items[1]).toMatchObject({ allDay: true, at: '2027-01-06T00:00:00.000Z' });
    expect(planAction('google-calendar', items[0]!, 'delete', undefined, all)?.args).toEqual({
      calendar: 'primary',
      eventId: 'e1',
    });
  });

  it('reads the JSON inside the text of an MCP server', () => {
    const { items } = card(
      'jira',
      'searchJiraIssuesUsingJql',
      text({
        issues: [
          {
            id: '1',
            key: 'ENG-7',
            fields: {
              summary: 'Falha no login',
              status: { name: 'In Progress' },
              assignee: { displayName: 'Bia' },
              priority: { name: 'High' },
              duedate: '2027-02-01',
            },
          },
        ],
      }),
      { cloudId: 'c1' },
    );
    expect(items[0]).toMatchObject({
      ref: 'ENG-7',
      key: 'ENG-7',
      title: 'Falha no login',
      state: { label: 'In Progress', tone: 'info' },
      people: [{ name: 'Bia', role: 'assignee' }],
      priority: 'High',
      dueAt: '2027-02-01T00:00:00.000Z',
    });
  });

  it('finds the items in prose by their links to the service, and no others', () => {
    const { items } = card(
      'sentry',
      'search_issues',
      text(
        '1. [WEB-1: TypeError](https://acme.sentry.io/issues/WEB-1)\n[docs](https://evil.example/x)',
      ),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'WEB-1: TypeError',
      url: 'https://acme.sentry.io/issues/WEB-1',
    });
    expect(planAction('sentry', items[0]!, 'resolve', undefined, all)?.args).toEqual({
      issueUrl: 'https://acme.sentry.io/issues/WEB-1',
      status: 'resolved',
    });
  });

  it('counts money in the unit of its currency', () => {
    const invoice = (currency: string, amount_due: number) =>
      card('stripe', 'list_invoices', text([{ id: 'in_1', currency, amount_due, status: 'paid' }]))
        .items[0]?.amount;
    expect(invoice('brl', 12_990)).toEqual({ value: 129.9, currency: 'BRL' });
    expect(invoice('jpy', 500)).toEqual({ value: 500, currency: 'JPY' });
  });

  it('shows rows of a database as a table', () => {
    const { items } = card(
      'postgres',
      'query',
      { columns: ['id', 'nome'], rows: [['1', null]], rowCount: 1, omitted: 0 },
      { sql: 'select id, nome from clientes' },
    );
    expect(items[0]).toMatchObject({
      kind: 'rows',
      title: 'select id, nome from clientes',
      rows: { columns: ['id', 'nome'], rows: [['1', '']], total: 1 },
    });
    const marked = text('Data:\n<untrusted-data-1>\n[{"a":1}]\n</untrusted-data-1>\nEnd');
    expect(card('supabase', 'execute_sql', marked, { query: 'select 1 a' }).items[0]?.rows).toEqual(
      {
        columns: ['a'],
        rows: [['1']],
        total: 1,
      },
    );
  });

  it('shows what was made, its kind and the picture of it', () => {
    const made = card(
      'magnific',
      'video_generate',
      text({ id: 'c1', status: 'processing', progress: 40 }),
      { prompt: 'Um farol ao entardecer' },
    );
    expect(made).toMatchObject({
      outcome: 'created',
      items: [
        { title: 'Um farol ao entardecer', media: 'video', progress: 40, state: { tone: 'info' } },
      ],
    });
    const done = card(
      'magnific',
      'creations_get',
      text({
        creations: [
          {
            id: 'c1',
            name: 'Farol',
            url: 'https://cdn.magnific.com/c1.mp4',
            thumbnail: 'https://cdn.magnific.com/c1.jpg',
          },
        ],
      }),
    );
    expect(done.items[0]).toMatchObject({
      media: 'video',
      url: 'https://cdn.magnific.com/c1.mp4',
      remoteImage: { url: 'https://cdn.magnific.com/c1.jpg', host: 'cdn.magnific.com' },
    });
  });

  it('keeps what it does not know out of the card', () => {
    const { items } = card('linear', 'get_issue', text({ identifier: 'ENG-1', title: 'A' }));
    expect(items).toEqual([{ kind: 'issue', ref: 'ENG-1', key: 'ENG-1', title: 'A' }]);
  });

  it('gives no card to an answer without items, or to a tool that only helps', () => {
    const none = (integrationId: string, tool: string, value: unknown) =>
      buildCard({ integrationId, accountId: null, tool, args: {}, value, toolCallId: 's' });
    expect(none('gmail', 'search_threads', {})).toBeNull();
    expect(none('gmail', 'list_labels', { labels: [{ id: 'a', name: 'b' }] })).toBeNull();
    expect(none('linear', 'list_issues', text('No issues found'))).toBeNull();
    expect(none('unknown', 'x', { title: 'a' })).toBeNull();
    expect(none('linear', 'constructor', { title: 'a' })).toBeNull();
  });

  it('counts the items it has no room for and shows each one once', () => {
    const threads = Array.from({ length: 30 }, (_, n) => ({ id: `t${n}`, subject: `S${n}` }));
    const built = card('gmail', 'search_threads', { threads: [...threads, threads[0]] });
    expect(built.items).toHaveLength(20);
    expect(built.more).toBe(10);
  });

  it('refuses an address that is not a public page', () => {
    const { items } = card(
      'linear',
      'get_issue',
      text({ id: '1', title: 'A', url: 'javascript:alert(1)', joinUrl: 'http://a.example' }),
    );
    expect(items[0]).not.toHaveProperty('url');
    expect(items[0]).not.toHaveProperty('joinUrl');
  });

  it('offers only an action whose tool can run, and words only where they are needed', () => {
    const { items } = card('linear', 'get_issue', text({ identifier: 'ENG-1', title: 'A' }));
    const item = items[0]!;
    expect(actionsFor('linear', item, () => false)).toEqual([]);
    expect(actionsFor('linear', item, (tool) => tool === 'save_issue')).toEqual(['complete']);
    expect(planAction('linear', item, 'comment', undefined, all)).toBeNull();
    expect(planAction('linear', item, 'archive', undefined, all)).toBeNull();
  });

  it('loads a picture without a click only from a host of the service', () => {
    const youtube = picturesOf('youtube');
    expect(youtube('i.ytimg.com')).toBe(true);
    expect(youtube('ytimg.com.evil.example')).toBe(false);
    expect(youtube('evilytimg.com')).toBe(false);
    expect(picturesOf('notion')('www.notion.so')).toBe(false);
  });
});

/** A card for a tool that the catalogue does not have would never be shown. */
it('only names tools of the catalogue', async () => {
  const { serviceCards } = await import('./services');
  const catalogue = createIntegrationCatalogue({ delivery: 'm7' });
  const missing = catalogue.entries().flatMap((entry) => {
    const known = new Set(entry.scopes.flatMap((scope) => scope.tools));
    const service = serviceCards(entry.id);
    const named = [
      ...Object.keys(service?.tools ?? {}),
      ...Object.values(service?.actions ?? {}).flatMap((rules) => rules.map(({ tool }) => tool)),
    ];
    return named.filter((tool) => !known.has(tool)).map((tool) => `${entry.id}.${tool}`);
  });
  expect(missing).toEqual([]);
});

it('has a card for every service that gives tools to an agent', async () => {
  const { serviceCards } = await import('./services');
  const catalogue = createIntegrationCatalogue({ delivery: 'm7' });
  const without = catalogue
    .entries()
    .filter((entry) => (entry.mcp ?? entry.native) && !serviceCards(entry.id))
    .map(({ id }) => id);
  expect(without).toEqual([]);
});

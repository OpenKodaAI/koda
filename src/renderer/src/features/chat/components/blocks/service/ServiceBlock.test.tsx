import { act, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ServiceItem } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { cardOf, showCard } from './service-test';

initI18n({}, 'en');

let harness: Harness;
beforeEach(() => {
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
});
afterEach(() => setDataLayerForTests(undefined));

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';

/** An item of every kind, and the words that its drawing must have when it is alone. */
const facts: Record<
  ServiceItem['kind'],
  { item: Partial<ServiceItem>; says: (string | RegExp)[] }
> = {
  message: {
    item: {
      text: 'How it begins',
      people: [{ name: 'Ines Moreau', role: 'from' }],
      place: '#sales',
      unread: true,
      attachments: 2,
    },
    says: ['How it begins', 'Ines Moreau', '#sales', '2 attachments'],
  },
  event: {
    item: {
      at: '2027-03-04T00:00:00Z',
      allDay: true,
      location: 'Room 4',
      people: [{ name: 'Aiko Sato', role: 'attendee' }],
    },
    says: ['4', /All day/, 'Room 4', 'Aiko Sato'],
  },
  file: {
    item: { mime: 'application/pdf', sizeBytes: 2048, place: 'Finance' },
    says: [/2\s?KB/, 'Finance'],
  },
  issue: {
    item: {
      key: 'ENG-4',
      state: { label: 'In Review', tone: 'info' },
      priority: 'High',
      people: [{ name: 'Priya Nair', role: 'assignee' }],
      labels: ['billing'],
      dueAt: '2027-03-04T00:00:00Z',
    },
    says: ['ENG-4', 'In Review', 'High', 'Priya Nair', 'billing', /^Due .*4/],
  },
  page: {
    item: {
      text: 'The first lines',
      place: 'Handbook',
      people: [{ name: 'Aiko Sato', role: 'author' }],
    },
    says: ['The first lines', 'Handbook', 'Aiko Sato'],
  },
  design: { item: { image: PIXEL, place: 'Website' }, says: ['Website'] },
  deployment: {
    item: {
      state: { label: 'Ready', tone: 'success' },
      branch: 'main',
      commit: '9f3c1ab27d41',
      durationSeconds: 48,
    },
    says: ['Ready', 'main', '9f3c1ab', '48s'],
  },
  alert: {
    item: { state: { label: 'Unresolved', tone: 'danger' }, count: 12_480, users: 1_932 },
    says: ['Unresolved', '12.5K', '1.9K'],
  },
  payment: {
    item: {
      amount: { value: 1960, currency: 'EUR' },
      state: { label: 'Open', tone: 'warning' },
      people: [{ name: 'Moreau & Fils', role: 'customer' }],
    },
    says: ['€1,960.00', 'Open', 'Moreau & Fils'],
  },
  contact: {
    item: { company: 'Okafor Studio', email: 'daniel@okafor.example', phone: '+39 02 5550 1234' },
    says: ['Okafor Studio', 'daniel@okafor.example', '+39 02 5550 1234'],
  },
  product: {
    item: { amount: { value: 29, currency: 'USD' }, stock: 0 },
    says: ['$29.00', 'Out of stock'],
  },
  video: {
    item: { image: PIXEL, place: 'Acme', durationSeconds: 92, views: 184_200, likes: 9_310 },
    says: ['Acme', '1:32', '184.2K views', '9.3K likes'],
  },
  media: { item: { media: 'video', progress: 62 }, says: ['Creating', '62%'] },
  rows: {
    item: { rows: { columns: ['plan', 'seats'], rows: [['team', '5832']], total: 18 } },
    says: ['plan', 'seats', 'team', '5832', '1 of 18 rows'],
  },
  resource: {
    item: { text: 'postgres:17', state: { label: 'running', tone: 'success' } },
    says: ['postgres:17', 'running'],
  },
};
const kinds = Object.keys(facts) as ServiceItem['kind'][];

describe('the card of a service (L08 §9.4)', () => {
  it.each(kinds)('draws a %s with what the service said', (kind) => {
    const { item, says } = facts[kind];
    showCard(harness, cardOf([{ kind, title: 'The title', ...item }]));
    const card = screen.getByRole('group', { name: /^Gmail · Found/ });
    expect(within(card).getAllByText('The title').length).toBeGreaterThan(0);
    for (const words of says) expect(within(card).getAllByText(words).length).toBeGreaterThan(0);
  });

  it.each(kinds)('says nothing about a %s that the service did not say', (kind) => {
    const { container } = showCard(harness, cardOf([{ kind, title: 'The title' }]), {
      compose: undefined,
    });
    // The name of the service, what happened, the title, and the initials of a contact.
    expect(container.textContent).toMatch(/^GmailFound [01] [a-z]+(TT)?The title$/);
  });

  it.each(kinds)('draws more than one %s, each by its name', (kind) => {
    showCard(
      harness,
      cardOf([
        { kind, title: 'The first', ...facts[kind].item },
        { kind, title: 'The second' },
      ]),
    );
    expect(screen.getAllByText('The first').length).toBeGreaterThan(0);
    expect(screen.getAllByText('The second').length).toBeGreaterThan(0);
  });

  it('shows four items, then the others, then how many stayed at the service', async () => {
    const items = Array.from({ length: 6 }, (_, index): ServiceItem => ({
      kind: 'page',
      title: `Page ${index + 1}`,
    }));
    showCard(harness, cardOf(items, { integrationId: 'notion', more: 9 }));
    expect(screen.getByText('Found 15 pages')).toBeInTheDocument();
    expect(screen.getByText('Page 4')).toBeInTheDocument();
    expect(screen.queryByText('Page 5')).toBeNull();
    expect(screen.queryByText('9 more in Notion')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /2 more/ }));
    expect(screen.getByText('Page 6')).toBeInTheDocument();
    expect(screen.getByText('9 more in Notion')).toBeInTheDocument();
  });

  it('counts items of several kinds as items', () => {
    showCard(
      harness,
      cardOf([
        { kind: 'page', title: 'A page' },
        { kind: 'file', title: 'A file' },
      ]),
    );
    expect(screen.getByText('Found 2 items')).toBeInTheDocument();
  });

  it('names the account only when the service has more than one', async () => {
    const block = cardOf([{ kind: 'message', title: 'A mail' }]);
    const catalogue = await harness.client.integrations.list({});
    const gmail = catalogue.find(({ id }) => id === 'gmail');
    const linear = catalogue.find(({ id }) => id === 'linear');
    const billing = gmail?.accounts.find(({ name }) => name === 'Acme Billing');
    const first = showCard(harness, { ...block, accountId: billing?.id });
    expect(await screen.findByText('Acme Billing')).toBeInTheDocument();
    first.unmount();
    showCard(harness, {
      ...block,
      integrationId: 'linear',
      accountId: linear?.accounts[0]?.id,
    });
    await act(async () => {});
    expect(screen.getByText('Linear')).toBeInTheDocument();
    expect(screen.queryByText(linear?.accounts[0]?.name ?? '')).toBeNull();
  });

  it('opens a picture that a service made in the viewer', async () => {
    showCard(
      harness,
      cardOf([
        { kind: 'media', media: 'image', title: 'Hills', image: PIXEL },
        { kind: 'media', media: 'model', title: 'Chair' },
      ]),
    );
    expect(screen.getByText('3D')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open image: Hills' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('asks before it loads a picture from the internet', () => {
    const { container } = showCard(
      harness,
      cardOf([
        {
          kind: 'video',
          title: 'A tour',
          durationSeconds: 92,
          remoteImage: { url: 'https://i.ytimg.com/vi/a.jpg', host: 'i.ytimg.com' },
        },
      ]),
    );
    expect(container.querySelector('img[src^="http"]')).toBeNull();
    expect(screen.getByText(/i\.ytimg\.com/)).toBeInTheDocument();
    expect(screen.getByText('1:32')).toBeInTheDocument();
  });
});

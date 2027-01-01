import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { KodaError } from '@koda/contracts/errors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EventSubscription } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { InstantDelivery } from './InstantDelivery';
import { SubscriptionDialog } from './SubscriptionDialog';
import { SubscriptionList } from './SubscriptionList';

/** Webhooks at other services: "Receive instantly" and the list of Settings (L18 §5.16, §9). */

const accountId = 'acc_01JM0CK0000000000000000001';
const row = (more: Partial<EventSubscription> = {}): EventSubscription => ({
  id: 'evs_01JM0CK0000000000000000001',
  source: 'linear',
  accountId,
  resource: 'team:KODA',
  receiver: 'desktop',
  state: 'pending',
  registration: 'manual',
  url: 'https://koda.example.net/events/abc123',
  scheme: 'linear',
  lastDeliveryAt: null,
  lastError: null,
  usedBy: { automationIds: [], taskLinkIds: [] },
  ...more,
});

beforeEach(() => {
  initI18n({ automations: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await advance(500);
};
const dialog = (source: 'linear' | 'whatsapp', options: MountOptions) =>
  mountScreen(
    <SubscriptionDialog
      open
      onOpenChange={() => undefined}
      source={source}
      accountId={accountId}
      resource={source === 'whatsapp' ? 'messages' : 'team:KODA'}
      name={source}
      only={source === 'whatsapp' ? 'manual' : undefined}
    />,
    options,
  );

it('L18 §5.16: a webhook that Koda cannot make can be pasted', async () => {
  const asked: unknown[] = [];
  await dialog('linear', {
    instead: {
      'eventSubscriptions.list': () => [row()],
      'eventSubscriptions.register': (input) => {
        asked.push(input);
        if (asked.length === 1) throw new KodaError('integrations.scope_missing');
        return {
          value: { ...row(), events: ['issue.created'], needsSecret: true },
          changeSeq: 1,
        };
      },
    },
  });
  await press('Set up');
  expect(screen.getByText(/could not make the webhook/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: /I make it/ }));
  await press('Set up');
  expect(asked).toEqual([
    expect.objectContaining({ registration: 'koda' }),
    expect.objectContaining({ registration: 'manual', resource: 'team:KODA' }),
  ]);
  expect(screen.getByLabelText('Address')).toHaveValue('https://koda.example.net/events/abc123');
  expect(screen.getByText('issue.created')).toBeInTheDocument();
});

it('L18 §5.5: without an address the way on is Settings, and nothing else is offered', async () => {
  await dialog('linear', {
    refusal: (path) =>
      path === 'eventSubscriptions.register'
        ? new KodaError('automation.no_reachable_address')
        : undefined,
  });
  await press('Set up');
  expect(screen.getByRole('link')).toHaveAttribute('href', '/settings/automations');
  expect(screen.queryByText(/could not make the webhook/)).toBeNull();
});

it('R4305: WhatsApp has its address and the verify token, and no secret to type', async () => {
  const whatsapp = row({ source: 'whatsapp', scheme: 'whatsapp', resource: 'messages' });
  await dialog('whatsapp', {
    instead: {
      'eventSubscriptions.list': () => [whatsapp],
      'eventSubscriptions.register': () => ({
        value: { ...whatsapp, events: [], needsSecret: false },
        changeSeq: 1,
      }),
    },
  });
  expect(screen.queryByRole('radio')).toBeNull();
  await press('Set up');
  expect(screen.getByLabelText('Verify token')).toHaveValue('abc123');
  expect(document.querySelector('input[type=password]')).toBeNull();
});

it('L18 §9: offers to receive instantly what has no webhook yet', async () => {
  await mountScreen(
    <InstantDelivery
      source="linear"
      name="Linear"
      accountId={accountId}
      watched={[
        { resource: 'team:KODA', label: 'KODA' },
        { resource: 'team:WEB', label: 'WEB' },
      ]}
    />,
    { instead: { 'eventSubscriptions.list': () => [row({ state: 'verified' })] } },
  );
  expect(screen.getByText('Receiving')).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Receive instantly' })).toHaveLength(1);
});

it('R4744: says that the webhooks could not be loaded, and tries again', async () => {
  let fails = true;
  await mountScreen(
    <InstantDelivery
      source="linear"
      name="Linear"
      accountId={accountId}
      watched={[{ resource: 'team:KODA', label: 'KODA' }]}
    />,
    {
      refusal: (path) =>
        fails && path === 'eventSubscriptions.list' ? new KodaError('core.internal') : undefined,
      instead: { 'eventSubscriptions.list': () => [] },
    },
  );
  // The data layer tries again by itself first.
  await advance(5_000);
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load the webhooks.');
  fails = false;
  await press('Retry');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: 'Receive instantly' })).toBeInTheDocument();
});

it('L18 §9: lists the webhooks with their state and removes one after a yes', async () => {
  const removed: unknown[] = [];
  await mountScreen(<SubscriptionList />, {
    instead: {
      'eventSubscriptions.list': () => [
        row({ state: 'failing', usedBy: { automationIds: ['aut_1'], taskLinkIds: [] } as never }),
      ],
      'eventSubscriptions.remove': (input) => {
        removed.push(input);
        return { ok: true, changeSeq: 1 };
      },
    },
  });
  expect(screen.getByText('Failing')).toBeInTheDocument();
  expect(screen.getByText('Used by 1 automation or task source')).toBeInTheDocument();
  await press('Remove');
  expect(removed).toHaveLength(0);
  expect(screen.getByRole('dialog')).toHaveTextContent('Delete the webhook at the service');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
  await advance(500);
  expect(removed).toEqual([expect.objectContaining({ id: row().id })]);
});

it('L18 §9: the details say when the last delivery came, and nothing before the first one', async () => {
  let lastDeliveryAt: string | null = '2026-07-20T10:00:00.000Z';
  const instead = {
    'eventSubscriptions.list': () => [row({ state: 'verified', lastDeliveryAt })],
  };
  await mountScreen(<SubscriptionList />, { instead });
  await press('Details');
  expect(screen.getByText(/^Last delivery on /)).toBeVisible();
  cleanup();
  lastDeliveryAt = null;
  await mountScreen(<SubscriptionList />, { instead });
  await press('Details');
  expect(screen.queryByText(/^Last delivery/)).toBeNull();
});

import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { ServiceItem } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { cardOf, showCard } from './service-test';

initI18n({}, 'en');

/** The first mail in the card of the demo, which is the second block of its message. */
const mail: ServiceItem = {
  kind: 'message',
  ref: '18f3a1c2',
  title: 'VAT number missing on our invoice',
  url: 'https://mail.google.com/mail/u/0/#inbox/18f3a1c2',
  people: [{ name: 'Ines Moreau', role: 'from' }],
  actions: ['reply', 'archive', 'delete'],
};
const messageId = fixtureId('msg', 'dm-rune:rune-s2');
const card = cardOf([mail]);

let harness: Harness;
let refused: KodaError | undefined;
beforeEach(() => {
  refused = undefined;
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: ({ client }) =>
      wrapClient(client, (path, call) =>
        path === 'integrations.act'
          ? (...args) => (refused ? Promise.reject(refused) : call(...args))
          : call,
      ),
  });
  setDataLayerForTests(harness.layer);
  // The mock Core finds a message in the conversations that somebody opened.
  harness.core.sim.sessions.log(fixtureId('cnv', 'dm-rune'));
});
afterEach(() => setDataLayerForTests(undefined));

const calls = () => harness.callsTo('integrations.act').map(({ input }) => input);
const sent = { messageId, block: 1, ref: mail.ref };
const openMenu = () =>
  userEvent.click(screen.getByRole('button', { name: `Actions for ${mail.title}` }));
const choose = async (name: string) => {
  await openMenu();
  await userEvent.click(await screen.findByRole('menuitem', { name }));
};

describe('what a person does with an item of a service (L08 §9.4)', () => {
  it('runs an action at the place of the item', async () => {
    showCard(harness, card, { messageId });
    await choose('Archive');
    await waitFor(() => expect(calls()).toMatchObject([{ ...sent, action: 'archive' }]));
  });

  it('asks for the words of a reply in the card, and sends nothing without them', async () => {
    showCard(harness, card, { messageId });
    await userEvent.click(screen.getByRole('button', { name: `Reply · ${mail.title}` }));
    const field = screen.getByRole('textbox', { name: `Write a reply · ${mail.title}` });
    expect(field).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await userEvent.type(field, 'It is on its way.');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(calls()).toMatchObject([{ ...sent, action: 'reply', text: 'It is on its way.' }]),
    );
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it('forgets a reply that the person leaves with Escape', async () => {
    showCard(harness, card, { messageId });
    await userEvent.click(screen.getByRole('button', { name: `Reply · ${mail.title}` }));
    await userEvent.keyboard('No{Escape}');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: `Actions for ${mail.title}` })).toHaveFocus();
    expect(calls()).toEqual([]);
  });

  it('asks before it deletes', async () => {
    showCard(harness, card, { messageId });
    await choose('Delete');
    const dialog = await screen.findByRole('dialog', { name: `Delete “${mail.title}”?` });
    expect(calls()).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls()).toMatchObject([{ ...sent, action: 'delete' }]));
  });

  it('says why an action failed, and keeps the words', async () => {
    refused = new KodaError('db.conflict');
    showCard(harness, card, { messageId });
    await userEvent.click(screen.getByRole('button', { name: `Reply · ${mail.title}` }));
    await userEvent.type(screen.getByRole('textbox'), 'Hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('status')).not.toBeEmptyDOMElement());
    expect(screen.getByRole('textbox')).toHaveValue('Hello');
  });

  it('says what was done, and offers nothing for what is deleted', () => {
    const at = '2027-01-02T10:00:00.000Z';
    const first = showCard(harness, cardOf([{ ...mail, done: { action: 'reply', at } }]), {
      messageId,
    });
    expect(screen.getByRole('status')).toHaveTextContent('You replied');
    first.unmount();
    showCard(harness, cardOf([{ ...mail, done: { action: 'delete', at } }]), { messageId });
    expect(screen.getByRole('status')).toHaveTextContent('You deleted this');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('gives the agent words with the service, the title and the id, and sends nothing', async () => {
    const compose = vi.fn();
    showCard(harness, card, { messageId, compose });
    await userEvent.click(screen.getByRole('button', { name: `Draft a reply · ${mail.title}` }));
    expect(compose).toHaveBeenCalledWith(`@Gmail Reply to “${mail.title}” (18f3a1c2): `);
    await choose('Summarize');
    await waitFor(() => expect(compose).toHaveBeenCalledTimes(2));
    expect(calls()).toEqual([]);
  });

  it('only opens and copies in a conversation that is read-only', async () => {
    showCard(harness, card, { messageId, compose: undefined });
    expect(screen.getByRole('link', { name: `Open · ${mail.title} · Gmail` })).toHaveAttribute(
      'href',
      mail.url,
    );
    await openMenu();
    expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual([
      'Copy link',
    ]);
  });

  it('shows no action that the Core could not place', () => {
    const { ref: _, ...unknown } = mail;
    showCard(harness, cardOf([unknown]), { messageId });
    expect(screen.queryByRole('button', { name: /^Reply/ })).toBeNull();
  });
});

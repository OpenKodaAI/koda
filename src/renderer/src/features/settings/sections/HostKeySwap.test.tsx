import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { HostQuestions } from '@/features/hosts';
import { HostsSection } from './HostsSection';
import { setupSection } from './settings-test';

const SLOW = { timeout: 30_000 };

/**
 * The dialog follows the host. Somebody in the middle can answer the next look, which a test from
 * another window makes, while the person still compares the first fingerprint.
 */
it('R5429: a key that comes while the dialog is open is said and compared before any button trusts it', async () => {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({}, 'en');
  const { value } = await h.core.client.hosts.create({
    host: { name: 'new-box', address: 'new-box.example.com' },
    idempotencyKey: crypto.randomUUID(),
  });
  const host = h.core.state.hosts.get(value.id);
  h.show(
    <MemoryRouter>
      <HostsSection />
      <HostQuestions />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Connect new-box' }, SLOW));
  const dialog = within(await screen.findByRole('dialog', { name: 'Is this new-box?' }, SLOW));
  const first = (await dialog.findByText(/^SHA256:/)).textContent;
  expect(first).toBe(host.link.shownKey?.sha256);

  const swapped = `SHA256:${'M'.repeat(43)}`;
  host.link.shownKey = { alg: 'ssh-ed25519', sha256: swapped };
  act(() => void h.core.state.hosts.changed(host.id));
  expect(await dialog.findByRole('alert', undefined, SLOW)).toHaveTextContent(
    'The host shows another key now.',
  );
  const both = dialog.getAllByText(/^SHA256:/).map((key) => key.textContent);
  expect(both).toEqual([first, swapped]);
  expect(dialog.queryByRole('button', { name: /^Trust/ })).toBeNull();

  fireEvent.click(dialog.getByRole('button', { name: 'Compare the other key' }));
  expect(h.callsTo('hosts.trustKey')).toHaveLength(0);
  expect(dialog.queryByRole('alert')).toBeNull();
  expect(dialog.getByText(/^SHA256:/)).toHaveTextContent(swapped);
  fireEvent.click(dialog.getByRole('button', { name: 'Trust and connect' }));
  await waitFor(() => expect(h.callsTo('hosts.trustKey')).toHaveLength(1), SLOW);
  expect(h.callsTo('hosts.trustKey')[0]?.input).toMatchObject({ sha256: swapped });
});

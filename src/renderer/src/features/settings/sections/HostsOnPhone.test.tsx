import { fireEvent, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { fixtureId } from '@/services/data/test-harness';
import { SettingsPageView } from '../components/SettingsPageView';
import { HostsSection } from './HostsSection';
import { setupSection } from './settings-test';

/** A forward is a listener on the desktop's own `127.0.0.1` (L24b §5.9). */
it('R5428: a phone shows a port that is open on the computer without a link to itself or a form', async () => {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({ target: 'pwa' }, 'en');
  const id = fixtureId('hst', 'mac-mini') as `hst_${string}`;
  await h.core.client.hosts.forwards.open({
    hostId: id,
    remotePort: 3000,
    idempotencyKey: crypto.randomUUID(),
  });
  h.show(
    <MemoryRouter>
      <HostsSection />
    </MemoryRouter>,
  );
  const row = within(await screen.findByRole('listitem', { name: 'mac-mini' }));
  fireEvent.click(row.getByRole('button', { name: /Details/i }));
  const ports = within(
    await screen.findByRole('heading', { name: 'Open ports' }).then((h4) => h4.parentElement!),
  );
  await ports.findByText('mac-mini:3000', {}, { timeout: 30_000 });
  expect(ports.getByText(/^on port \d+ of your computer, and reached only there$/)).toBeVisible();
  expect(ports.queryByRole('link')).toBeNull();
  expect(ports.queryByRole('textbox')).toBeNull();
  // Closing one is a command of the Core, so it works from here too.
  expect(ports.getByRole('button', { name: 'Close mac-mini:3000' })).toBeVisible();
  // The row of the computer that runs Koda, and what a host without a trusted key says.
  expect(screen.getByText('Your computer')).toBeVisible();
  expect(screen.queryByText(/this computer/i)).toBeNull();
});

it('says once on a page that the settings belong to the computer', async () => {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({ target: 'pwa' }, 'en');
  h.show(
    <MemoryRouter>
      <SettingsPageView section="hosts" />
    </MemoryRouter>,
  );
  const allow = await screen.findByRole('switch', { name: /Allow remote access/ });
  expect(allow).toBeDisabled();
  expect(screen.getAllByText('Change these on the computer that runs Koda.')).toHaveLength(1);
});

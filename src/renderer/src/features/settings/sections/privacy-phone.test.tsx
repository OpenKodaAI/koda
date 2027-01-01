import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { PrivacySection } from './PrivacySection';
import { setupSection, unfold } from './settings-test';

const show = async (target: 'pwa' | 'web') => {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({ target }, 'en');
  h.show(
    <MemoryRouter>
      <PrivacySection />
    </MemoryRouter>,
  );
  await unfold('Maintenance');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Recount storage' })).toBeEnabled(),
  );
};
/** What the Core takes from its own computer only. */
const LOCAL = ['Export', 'Check now', 'Back up now', 'Delete all data', 'Clear memory'];

it('L26 §5.6, L24 §5.6: a phone reads where to do what the Core would refuse it, and has no button for it', async () => {
  await show('pwa');
  for (const name of LOCAL) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(screen.getAllByText('Do this on your computer.').length).toBeGreaterThanOrEqual(8);
  expect(screen.queryByRole('switch', { name: /backup/i })).toBeNull();
  // The Core takes these from a phone (L24 §5.6).
  expect(screen.getByRole('button', { name: 'Clear cache' })).toBeEnabled();
});

it('L26 §5.6: the computer keeps every button', async () => {
  await show('web');
  expect(screen.queryByText('Do this on your computer.')).toBeNull();
  expect(screen.getByRole('button', { name: 'Delete all data' })).toBeEnabled();
});

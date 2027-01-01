import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { DataLayerProvider } from '@/services';
import { createHarness } from '@/services/data/test-harness';
import { resetFirstRunForTests, useFirstRun } from './use-first-run';

beforeEach(resetFirstRunForTests);

function Start() {
  useFirstRun();
  return <output>{useLocation().pathname}</output>;
}

it.each([
  ['desktop', '/welcome'],
  ['pwa', '/chat/one'],
] as const)('R4917: a new workspace opens %s at %s', async (target, at) => {
  const h = createHarness({ target, params: 'live=off&seed=empty' });
  render(
    <DataLayerProvider layer={h.layer}>
      <MemoryRouter initialEntries={['/chat/one']}>
        <Start />
      </MemoryRouter>
    </DataLayerProvider>,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.getByRole('status')).toHaveTextContent(at);
  h.layer.dispose();
  h.core.dispose();
});

import { screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { ProvidersSection } from './ProvidersSection';
import { setupSection } from './settings-test';

/** The seed has a plan (Max 20x), a refused key (OpenRouter) and rows that were never connected. */
async function openProviders() {
  const h = await setupSection();
  const view = h.show(
    <MemoryRouter>
      <TooltipProvider>
        <ProvidersSection />
      </TooltipProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: /^Anthropic/ });
  return view;
}

it('names the plan of a provider, never the object that holds it', async () => {
  const { container } = await openProviders();
  const plan = screen.getByRole('link', { name: /^Anthropic/ });
  expect(plan).toHaveAccessibleName(/Anthropic\s*3 models · Max 20x/);
  expect(plan.getAttribute('href')).toMatch(/^\/providers\?provider=/);
  expect(container.innerHTML).not.toContain('[object');
});

it('R5811: says what is wrong only with what needs a person, and puts it first', async () => {
  await openProviders();
  const broken = screen.getByRole('link', { name: /^OpenRouter/ });
  expect(within(broken).getByText('Error')).toBeVisible();
  expect(screen.getAllByRole('link')[0]).toBe(broken);
  expect(screen.getAllByText('Error')).toHaveLength(1);
  expect(screen.queryByText('Mistral')).toBeNull();
});

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import type { Agent } from '@/domain';
import type { CatalogueItem } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { setMembers } from '../lib/commands';
import { AccountsSection } from './AccountsSection';

vi.mock('../lib/commands', () => ({ changeIntegration: vi.fn(), setMembers: vi.fn() }));
vi.mock('./AccountDetails', () => ({ AccountDetails: () => null }));

const agents = ['nova', 'rune', 'echo'].map(
  (id) =>
    ({ id, name: id, status: 'idle', mascot: { variant: 'nova', hue: 200 } }) as unknown as Agent,
);
const integration = (agentIds: string[]) =>
  ({
    ...{ id: 'linear', name: 'Linear', brand: 'linear', available: true, multiAccount: true },
    accounts: [
      { id: 'acc_one', name: 'Acme', handle: '@work', status: 'connected', isDefault: true, connectedAt: '2026-01-04T00:00:00Z', agentIds }, // prettier-ignore
    ],
  }) as unknown as CatalogueItem;

it('R5448: an agent that lost an account in another window does not get it back with a save', async () => {
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, 'en');
  vi.mocked(setMembers).mockResolvedValue(true as never);
  const section = (agentIds: string[]) => (
    <TooltipProvider>
      <AccountsSection integration={integration(agentIds)} agents={agents} />
    </TooltipProvider>
  );
  const { rerender } = render(section(['nova', 'rune']));
  fireEvent.click(screen.getByRole('button', { name: /Choose agents/ }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'echo' }));
  rerender(section(['nova']));
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(setMembers).toHaveBeenCalledExactlyOnceWith('linear', 'acc_one', ['nova', 'echo']),
  );
});

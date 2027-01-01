import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ConnectSourceDialog } from './ConnectSourceDialog';

const fixture = vi.hoisted(() => ({ available: true, connected: false }));
vi.mock('@/services', () => ({
  useQuery: (path: string) => ({
    status: 'ready',
    data:
      path === 'knowledge.sources'
        ? [
            {
              brand: 'github',
              connected: fixture.connected,
              accountIds: fixture.connected ? ['acc_one'] : [],
            },
          ]
        : { entries: [] },
  }),
}));
vi.mock('@/services/integrations', () => ({
  useIntegrationViews: () => ({
    status: 'ready',
    data: [
      { id: 'github', available: fixture.available, accounts: [{ id: 'acc_one', name: 'Acme' }] },
    ],
  }),
}));
beforeEach(() => {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
  fixture.available = true;
  fixture.connected = false;
});
function open() {
  render(
    <MemoryRouter>
      <ConnectSourceDialog agentId="agt_demo" brand="github" close={vi.fn()} />
    </MemoryRouter>,
  );
}
it('L13 AC 16: offers a connection only for available sources', () => {
  open();
  expect(screen.getByRole('link').getAttribute('href')).toBe('/integrations?integration=github');
});
it('L13 AC 16: preserves the unavailable state for a later connector', () => {
  fixture.available = false;
  open();
  expect(screen.queryByRole('link')).toBeNull();
});
it('L13 AC 16: identifies a browsable account by its stored display name', () => {
  fixture.connected = true;
  open();
  expect(screen.getByText(/Acme/)).toBeTruthy();
});

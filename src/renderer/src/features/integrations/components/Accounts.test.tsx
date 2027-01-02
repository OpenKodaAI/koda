import { TooltipProvider } from '@/design-system/primitives';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import type { AccountView } from '@/services/integrations';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { changeIntegration } from '../lib/commands';
import { HostGrants } from './HostGrants';
import { ActivitySection } from './ActivitySection';
import { ConnectionProgress } from './ConnectionProgress';
import { AccountRow } from './AccountRow';
import { AccountDetails } from './AccountDetails';
import type { CatalogueItem } from '@/services/integrations';

vi.mock('@/services/use-blob-url', () => ({ useBlobUrl: () => ({ url: undefined }) }));
vi.mock('../lib/commands', () => ({ changeIntegration: vi.fn() }));
vi.mock('@/services/data/hooks', () => ({
  useCommand: () => ({ run: vi.fn() }),
  useDataLayer: () => ({ target: 'web' }),
  useConnection: () => ({ state: 'ready', capabilities: null }),
  useQuery: (path: string) => ({
    status: 'ready',
    data:
      path === 'integrations.listActivity'
        ? {
            items: [
              {
                id: 'iac_one',
                action: { key: 'integrations.core.check' },
                at: '2026-01-04T00:00:00Z',
                result: 'pending',
              },
            ],
          }
        : path === 'hosts.list'
          ? [{ id: 'hst_one', name: 'studio' }]
          : { methods: [] },
  }),
}));
const account: AccountView = {
  id: 'acc_one',
  name: 'Acme',
  handle: '@work',
  status: 'connected',
  connectedAt: '2026-01-04T00:00:00Z',
  method: 'token',
  agentIds: [],
  isDefault: true,
  allowOnHosts: false,
  apiCredentialSet: false,
  apiScopes: [],
};
const integration: CatalogueItem = {
  id: 'linear',
  name: 'Linear',
  brand: 'linear',
  category: 'project',
  description: '',
  accounts: [account],
  status: 'connected',
  scopes: [],
  agentIds: [],
  kind: 'remote-mcp',
  multiAccount: true,
  delivery: 'M5',
  verification: 'verified',
  available: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, 'en');
});
afterEach(cleanup);

it('L16 AC 39: sends the single-use host challenge only after a deliberate confirmation', async () => {
  const user = userEvent.setup();
  vi.mocked(changeIntegration).mockResolvedValueOnce({
    confirmationRequired: true,
    challenge: 'one-use',
    message: { key: 'integrations.core.allow' },
  });
  render(<HostGrants id="linear" account={account} />);
  await user.click(screen.getByRole('switch'));
  expect(changeIntegration).toHaveBeenCalledExactlyOnceWith('integrations.setAllowOnHosts', {
    id: 'linear',
    accountId: 'acc_one',
    allow: true,
  });
  await user.click(await screen.findByRole('button', { name: 'Allow on hosts' }));
  await waitFor(() =>
    expect(changeIntegration).toHaveBeenLastCalledWith('integrations.setAllowOnHosts', {
      id: 'linear',
      accountId: 'acc_one',
      allow: true,
      challenge: 'one-use',
    }),
  );
});
it('L16 AC 31: acknowledges an owed manual revocation without an account', async () => {
  render(
    <HostGrants
      id="linear"
      owed={[
        {
          id: 'ihg_one',
          hostId: 'hst_one',
          accountLabel: 'Acme',
          integrationId: 'linear',
          kind: 'copy',
          status: 'revoke_owed',
          revocation: 'manual',
          revokeUrl: 'https://example.org/rotate',
        },
      ]}
    />,
  );
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.org/rotate');
  await userEvent.click(screen.getByRole('button', { name: 'I revoked it' }));
  expect(changeIntegration).toHaveBeenCalledExactlyOnceWith(
    'integrations.confirmHostGrantRevoked',
    { grantId: 'ihg_one' },
  );
});
it('L16 AC 37: checks the correct account and lists tools beyond enabled scopes', async () => {
  const row = { ...account, uncoveredTools: ['admin.write'] };
  render(
    <TooltipProvider>
      <AccountRow
        account={row}
        integration={integration}
        agents={[]}
        onReconnect={vi.fn()}
        onSetDefault={vi.fn()}
        onChooseAgents={vi.fn()}
        onDisconnect={vi.fn()}
      />
      <AccountDetails account={row} integration={integration} />
    </TooltipProvider>,
  );
  expect(screen.getByText(/admin.write/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: /^Actions for/ }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Check connection' }));
  expect(changeIntegration).toHaveBeenCalledWith('integrations.checkAccount', {
    accountId: 'acc_one',
    id: 'linear',
  });
});
it('L16 AC 13: translates activity without assuming an agent', () => {
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, 'pt-BR');
  render(
    <TooltipProvider>
      <ActivitySection integration={integration} agents={[]} />
    </TooltipProvider>,
  );
  expect(screen.getByText('Verificar conexão')).toBeTruthy();
});
it('L16 AC 36: device panel names the verified host and rejects unsafe destinations', () => {
  const panel = (verificationUri: string) => (
    <ConnectionProgress
      flowId="test-flow"
      brand="github"
      name="GitHub"
      event={{
        state: 'awaiting-user',
        deviceCode: { verificationUri, userCode: 'XXXX-XXXX', expiresAt: '2026-01-01T00:00:00Z' },
      }}
    />
  );
  const { rerender } = render(panel('https://example.org/device'));
  expect(screen.getByRole('link', { name: 'Copy code and open example.org' })).toBeTruthy();
  rerender(panel('file:///tmp/example'));
  expect(screen.queryByRole('link')).toBeNull();
});

it.each([
  ['en', true, 'Role can write', 'Timeout 14 s'],
  ['en', false, 'Role cannot write', 'Timeout 14 s'],
  ['en', null, 'Role write access unknown', 'Timeout 14 s'],
  ['pt-BR', true, 'O papel permite gravação', 'Tempo limite de 14 s'],
  ['pt-BR', false, 'O papel não permite gravação', 'Tempo limite de 14 s'],
  ['pt-BR', null, 'Permissão de gravação do papel desconhecida', 'Tempo limite de 14 s'],
] as const)(
  'L16 AC 28: reports the observed role in %s (%s) independently from grants',
  (lang, roleCanWrite, label, timeout) => {
    initI18n({ integrations: { en, 'pt-BR': ptBR } }, lang);
    const postgres = { tls: 'require', timeoutSeconds: 14, roleCanWrite } as const;
    const item = { ...integration, id: 'postgres', kind: 'native' as const };
    const { rerender } = render(
      <AccountDetails integration={item} account={{ ...account, postgres }} />,
    );
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText(timeout)).toBeVisible();
    expect(screen.getByText(/require/)).toBeVisible();
    rerender(<AccountDetails integration={item} account={account} />);
    expect(screen.queryByText(label)).toBeNull();
    expect(screen.queryByText(timeout)).toBeNull();
  },
);

it('L16 AC 25, 31: keeps PostgreSQL local and allows removal of any previous host grant', async () => {
  const previous: AccountView = {
    ...account,
    method: 'connection-string',
    grantsOnHosts: [
      {
        id: 'ihg_old',
        hostId: 'hst_one',
        status: 'needs_reauthorize',
        kind: 'copy',
        revocation: 'manual',
      },
    ],
  };
  render(<HostGrants id="postgres" account={previous} />);
  expect(screen.getByRole('switch')).toBeDisabled();
  expect(
    screen.getByText(
      'PostgreSQL stays on this computer because other hosts cannot enforce these TLS settings.',
    ),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Authorize again' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  expect(changeIntegration).toHaveBeenCalledExactlyOnceWith('integrations.revokeHostGrant', {
    id: 'postgres',
    accountId: previous.id,
    grantId: 'ihg_old',
  });
});

it('L16 §5.13: an account whose sign-in ends offers hosts only its API key for events', async () => {
  initI18n({ integrations: { en, 'pt-BR': ptBR } }, 'en');
  const signedIn: AccountView = {
    ...account,
    method: 'oauth-mcp',
    expiresAt: '2026-01-01T00:00:00Z',
  };
  const { rerender } = render(<HostGrants id="linear" account={signedIn} />);
  expect(screen.queryByRole('switch')).toBeNull();
  const withKey: AccountView = {
    ...signedIn,
    apiCredentialSet: true,
    grantsOnHosts: [
      {
        id: 'ihg_key',
        hostId: 'hst_one',
        status: 'revoke_owed',
        kind: 'copy',
        credential: 'api',
        revocation: 'none',
      },
    ],
  };
  rerender(<HostGrants id="linear" account={withKey} />);
  expect(screen.getByRole('switch', { name: /Allow on hosts/ })).toBeEnabled();
  expect(
    screen.getByText(
      'Only the API key for events goes to a host. The sign-in stays on this computer.',
    ),
  ).toBeVisible();
  expect(screen.getByText(/API key for events · Revocation pending/)).toBeVisible();
});

import type * as Services from '@/services';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { McpRegistry } from './McpRegistry';
import { McpImportReview } from './McpImportReview';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import pt from '../../i18n/pt-BR.json';
const { query, scan, apply } = vi.hoisted(() => ({
  query: vi.fn(),
  scan: vi.fn(),
  apply: vi.fn(),
}));
vi.mock('@/services', async (original) => ({
  ...(await original<typeof Services>()),
  useQuery: query,
  useCommand: () => ({ run: apply }),
  useConnection: () => ({ state: 'ready', capabilities: null }),
  useDataLayer: () => ({ readAfterWrites: scan }),
  errorCode: vi.fn(),
}));
initI18n({ integrations: { en, 'pt-BR': pt } }, 'en');
it('L15 AC 20: cached search shows its age and prefills a pinned package without launching', async () => {
  const pick = vi.fn();
  query.mockReturnValue({
    status: 'ready',
    data: {
      items: [
        {
          name: 'demo',
          version: '2.0.0',
          description: '<script>danger</script>',
          packages: [
            { registryType: 'npm', identifier: 'demo-db', version: '1.0.0', transport: 'stdio' },
          ],
          remotes: [],
        },
      ],
      nextCursor: 'next',
      ageMs: 60000,
    },
  });
  render(<McpRegistry pick={pick} />);
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Search'));
  expect(screen.getByText('Results from 1 min ago')).toBeVisible();
  expect(screen.getByText('<script>danger</script>')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /demo-db/ }));
  expect(pick).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'npm', version: '1.0.0', command: 'demo-db' }),
  );
  fireEvent.click(screen.getByText('Next'));
  expect(query).toHaveBeenLastCalledWith('mcp.searchRegistry', { query: '', cursor: 'next' });
});
it('L15 AC 19, 37: scans on demand and sends only candidate decisions with opt-in values', async () => {
  scan.mockResolvedValue([
    {
      id: 'fixture',
      name: 'docs',
      source: 'codex',
      scope: { kind: 'workspace' },
      endpoint: 'cmd',
      args: ['private'],
      envKeys: ['KEY'],
      flags: ['has-secrets'],
    },
  ]);
  apply.mockResolvedValue([{ name: 'docs', enabled: false }]);
  render(<McpImportReview />);
  expect(scan).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(en.mcpManage.scan));
  fireEvent.click(await screen.findByLabelText('docs'));
  fireEvent.click(screen.getByLabelText(en.mcpManage.importSecrets));
  fireEvent.click(screen.getByLabelText('private'));
  fireEvent.click(screen.getByText(en.mcpManage.apply));
  await waitFor(() =>
    expect(apply).toHaveBeenCalledWith({
      candidates: [{ id: 'fixture', include: true, importSecrets: true, secretArgs: [0] }],
    }),
  );
  expect(await screen.findByText(/Disabled/)).toBeVisible();
});

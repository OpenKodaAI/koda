import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import pt from '../../i18n/pt-BR.json';
import type * as Services from '@/services';
import { render, screen, act } from '@testing-library/react';
import { vi } from 'vitest';
import { useStream } from '@/services';
import { McpLogDialog } from '../McpLogDialog';
vi.mock('@/services', async (original) => ({
  ...(await original<typeof Services>()),
  useStream: vi.fn(),
  useConnection: () => ({ state: 'ready', capabilities: null }),
}));
initI18n({ integrations: { en, 'pt-BR': pt } }, 'en');
it('L15 AC 11: shows only redacted stream data and ignores repeated sequence numbers', () => {
  const server = {
    id: 'mcp_' + '0'.repeat(26),
    name: 'db',
    transport: 'stdio' as const,
    endpoint: 'db',
    status: 'running' as const,
    toolCount: 3,
  };
  render(<McpLogDialog server={server} onClose={vi.fn()} />);
  expect(screen.queryByText(/initialize/)).not.toBeInTheDocument();
  const callback = vi.mocked(useStream).mock.calls[0]?.[2];
  const line = {
    at: '2026-01-01T00:00:00.000Z',
    source: 'stderr',
    text: 'redacted ***',
    seq: 3,
    level: 'warn',
  };
  act(() => {
    void callback?.({ type: 'items', cursor: 3, items: [line, line] });
  });
  expect(screen.getAllByText('redacted ***')).toHaveLength(1);
});

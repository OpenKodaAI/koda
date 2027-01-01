import type * as Services from '@/services';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import pt from '../../i18n/pt-BR.json';
import { McpRuntimes } from './McpRuntimes';
import { useStream } from '@/services';

const { command, refresh, query } = vi.hoisted(() => ({
  command: vi.fn(),
  refresh: vi.fn(),
  query: vi.fn(),
}));
vi.mock('@/services', async (original) => ({
  ...(await original<typeof Services>()),
  useQuery: query,
  useCommand: (name: string) => ({ run: (input: unknown) => command(name, input) }),
  useStream: vi.fn(),
  useConnection: () => ({ state: 'ready', capabilities: null }),
}));
initI18n({ integrations: { en, 'pt-BR': pt } }, 'en');
const candidate = {
  kind: 'node',
  source: 'none',
  pinned: '22.1.1',
  bytes: 2048,
  url: 'https://example.invalid/archive',
  directory: '/fixtures/node',
};
beforeEach(() => {
  command.mockReset();
  query.mockImplementation((path) => ({
    status: 'ready',
    data:
      path === 'settings.all' ? { workspace: { 'mcp.runtime.preferManaged': false } } : [candidate],
    refetch: refresh,
  }));
});
it('L15 AC 26, 34: shows download details, requires consent and watches the returned job', async () => {
  const jobId = 'job_' + '0'.repeat(26);
  command.mockResolvedValueOnce({ jobId });
  render(<McpRuntimes />);
  fireEvent.click(screen.getByText(/Install Node/));
  expect(screen.getByText(/example.invalid/)).toBeVisible();
  expect(screen.getByText(/fixtures\/node/)).toBeVisible();
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Confirm'));
  await waitFor(() =>
    expect(useStream).toHaveBeenCalledWith('mcp.runtimeJob', { jobId }, expect.any(Function)),
  );
  expect(command).toHaveBeenCalledWith('mcp.installRuntime', { kind: 'node' });
  const callback = vi.mocked(useStream).mock.calls.at(-1)?.[2];
  act(() => {
    void callback?.({
      type: 'items',
      items: [{ step: 'verify', pct: 50, done: false }],
      cursor: 1,
    });
  });
  expect(screen.getByText(/50%/)).toBeVisible();
  act(() => {
    void callback?.({ type: 'items', items: [{ step: 'check', pct: 100, done: true }], cursor: 2 });
  });
  expect(refresh).toHaveBeenCalled();
});
it('L15 AC 35: changes the workspace preference without requesting an install', () => {
  render(<McpRuntimes />);
  fireEvent.click(screen.getByRole('switch'));
  expect(command.mock.calls).toEqual([
    ['settings.set', { key: 'mcp.runtime.preferManaged', value: true }],
  ]);
});

it('L15 AC 34: removal asks before stopping servers and reports the affected IDs', async () => {
  query.mockImplementation((path) => ({
    status: 'ready',
    data: path === 'settings.all' ? { workspace: {} } : [{ ...candidate, source: 'managed' }],
    refetch: refresh,
  }));
  command.mockResolvedValueOnce({ ok: true, stoppedServers: ['mcp_example'] });
  render(<McpRuntimes />);
  fireEvent.click(screen.getByText('Remove'));
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Remove'));
  await waitFor(() => expect(command).toHaveBeenCalledWith('mcp.removeRuntime', { kind: 'node' }));
  expect(await screen.findByText(/mcp_example/)).toBeInTheDocument();
});

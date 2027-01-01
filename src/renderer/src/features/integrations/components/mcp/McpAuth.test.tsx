import type * as Services from '@/services';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { runCommand, useStream } from '@/services';
import { McpAuth } from './McpAuth';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import pt from '../../i18n/pt-BR.json';
vi.mock('@/services', async (original) => ({
  ...(await original<typeof Services>()),
  runCommand: vi.fn(),
  useStream: vi.fn(),
  errorCode: vi.fn(),
  useConnection: () => ({ state: 'ready', capabilities: null }),
}));
initI18n({ integrations: { en, 'pt-BR': pt } }, 'pt-BR');
const flowId = 'fixture_flow';
const serverId = 'mcp_' + '0'.repeat(26);
beforeEach(() => {
  vi.mocked(runCommand)
    .mockReset()
    .mockResolvedValue({ ok: true })
    .mockResolvedValueOnce({ flowId });
  vi.mocked(useStream).mockClear();
});
async function begin(item: unknown, onCompleted = vi.fn()) {
  const ui = render(<McpAuth id={serverId} onCompleted={onCompleted} />);
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
  await waitFor(() =>
    expect(useStream).toHaveBeenCalledWith('mcp.authFlow', { flowId }, expect.any(Function)),
  );
  act(() => {
    void vi
      .mocked(useStream)
      .mock.calls.at(-1)?.[2]({ type: 'items', items: [item], cursor: 1 });
  });
  return ui;
}
it('L15 AC 27, 36: shows both origins and the private warning before issuer confirmation', async () => {
  const ui = await begin({
    state: 'confirming-issuer',
    serverOrigin: 'https://example.invalid',
    issuerOrigin: 'https://10.0.0.5',
    reason: 'private_origin',
  });
  expect(screen.getByText('https://example.invalid')).toBeVisible();
  expect(screen.getByText('https://10.0.0.5')).toBeVisible();
  expect(screen.getByRole('alert')).toBeVisible();
  expect(runCommand).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Confirmar'));
  await waitFor(() => expect(runCommand).toHaveBeenCalledWith('mcp.confirmAuthIssuer', { flowId }));
  ui.unmount();
  expect(runCommand).toHaveBeenCalledWith('mcp.cancelAuth', { flowId });
});
it('L15 AC 11: submits an optional client credential only through the flow-bound form', async () => {
  vi.mocked(runCommand)
    .mockResolvedValueOnce({ requestId: 'sfm_' + '0'.repeat(26) })
    .mockResolvedValueOnce({ ok: true, refs: {} })
    .mockResolvedValueOnce({ ok: true });
  await begin({ state: 'needs-client', issuerOrigin: 'https://example.invalid' });
  fireEvent.change(screen.getByLabelText(pt.mcpManage.clientId), { target: { value: 'app' } });
  fireEvent.input(screen.getByLabelText(pt.mcpManage.clientSecret), {
    target: { value: 'FAKE_CANARY' },
  });
  fireEvent.click(screen.getByText('Confirmar'));
  await waitFor(() =>
    expect(runCommand).toHaveBeenCalledWith('mcp.provideAuthClient', {
      flowId,
      clientId: 'app',
      secretFormId: 'sfm_' + '0'.repeat(26),
    }),
  );
  expect(vi.mocked(runCommand).mock.calls[1]?.[1]).toMatchObject({
    target: { kind: 'mcp', id: flowId },
  });
});

it('L15 §9: closing before start returns still cancels the flow', async () => {
  const ui = render(<McpAuth id={serverId} />);
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
  ui.unmount();
  await waitFor(() => expect(runCommand).toHaveBeenCalledWith('mcp.cancelAuth', { flowId }));
});

it('L15 AC 43: finishing sign-in refreshes review once even when the stream replays', async () => {
  const refresh = vi.fn();
  const item = { state: 'completed' };
  const ui = await begin(item, refresh);
  act(() => {
    void vi
      .mocked(useStream)
      .mock.calls.at(-1)?.[2]({ type: 'items', items: [item], cursor: 2 });
  });
  ui.unmount();
  expect(refresh).toHaveBeenCalledOnce();
  expect(runCommand).toHaveBeenCalledTimes(1);
});

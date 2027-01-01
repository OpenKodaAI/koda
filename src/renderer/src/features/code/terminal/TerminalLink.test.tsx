import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { codePeer } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { TerminalPane } from './TerminalPane';
import { display, ok, retire, session, streams } from './terminal-test-fixture';

let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
  retire.splice(0).forEach((end) => end());
  vi.restoreAllMocks();
});
function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <DataLayerProvider layer={peer.layer}>
      <MemoryRouter>
        <TooltipProvider>{children}</TooltipProvider>
      </MemoryRouter>
    </DataLayerProvider>
  );
}
async function activate(url: string) {
  peer = codePeer({ attachTerminal: async () => streams(), resizeTerminal: async () => ok() });
  render(<TerminalPane session={session} active refresh={vi.fn()} />, { wrapper: Wrapper });
  await waitFor(() => expect(display.link).toBeDefined());
  act(() => display.link?.(new MouseEvent('click'), url));
}

it('R4083: a link in the output opens only after its real destination is reviewed', async () => {
  const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  await activate('https://k\u043Eda.test/a\u202Eb');
  const dialog = await screen.findByRole('dialog');
  const link = within(dialog).getByRole('link', { name: 'terminal.link.open' });
  const destination = 'https://xn--kda-sed.test/a%E2%80%AEb';
  expect(within(dialog).getByText(destination)).toHaveAttribute('dir', 'ltr');
  expect(link).toHaveAttribute('href', destination);
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noreferrer');
  expect(ask).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'common:actions.cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it.each([
  'https://example.test@malicious.test/',
  'javascript:alert(1)',
  'file:///etc/passwd',
  'koda://settings',
  'not a url',
])('R4083: a link to %s does nothing', async (url) => {
  await activate(url);
  expect(screen.queryByRole('dialog')).toBeNull();
});

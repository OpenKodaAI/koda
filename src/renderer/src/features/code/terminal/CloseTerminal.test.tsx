import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, it, expect, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { TerminalView } from '@/services/code';
import { codePeer } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { useCloseTerminal } from './TerminalPane';
import { ok, session } from './terminal-test-fixture';

let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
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
function Tabs({ sessions }: { sessions: TerminalView[] }) {
  const close = useCloseTerminal(sessions);
  return (
    <>
      <button onClick={() => close.request(sessions[0]!, () => {})}>ask</button>
      {close.dialog}
    </>
  );
}
// The Core sends no generation for a first shell, nor for a tab without a live process.
const row = (state: TerminalView['state']): TerminalView => {
  const { generation: _, ...rest } = session;
  return { ...rest, state };
};
it('R4082 (R3903): a restart from another window dismisses the close confirmation of a first shell', async () => {
  const closeTerminal = vi.fn(async () => ok());
  peer = codePeer({ closeTerminal });
  const page = render(<Tabs sessions={[row('running')]} />, { wrapper: Wrapper });
  fireEvent.click(screen.getByText('ask'));
  await screen.findByRole('dialog');
  page.rerender(<Tabs sessions={[row('running')]} />);
  expect(screen.getByRole('dialog')).toBeVisible();
  page.rerender(<Tabs sessions={[row('starting')]} />);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  page.rerender(<Tabs sessions={[row('running')]} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(closeTerminal).not.toHaveBeenCalled();
});
it('L20 §9.7: a confirmed close ends the terminal that was reviewed', async () => {
  const closeTerminal = vi.fn(async () => ok());
  peer = codePeer({ closeTerminal });
  render(<Tabs sessions={[row('running')]} />, { wrapper: Wrapper });
  fireEvent.click(screen.getByText('ask'));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'common:actions.close' }));
  await waitFor(() => expect(closeTerminal).toHaveBeenCalledOnce());
});

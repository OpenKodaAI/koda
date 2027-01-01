import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, it, expect, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { TerminalView } from '@/services/code';
import { codePeer } from '@/services/data/code-test-peer';
import { fixtureId, type Harness } from '@/services/data/test-harness';
import { TerminalSessions } from './TerminalPage';
import { RuntimeTerminal } from './RuntimeTerminal';
import { TerminalPane } from './TerminalPane';
import * as grants from '../hooks/use-end-input-grant';

import { display, ok, retire, session, streams, worktree } from './terminal-test-fixture';

let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
  retire.splice(0).forEach((f) => f());
  vi.restoreAllMocks();
  vi.clearAllMocks();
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
it('L20 AC 17: restores the PTY, fits it, writes only user data, clears locally and asks before close', async () => {
  const calls: unknown[] = [];
  const writes: unknown[] = [];
  let finish = () => {};
  display.complete.mockImplementationOnce((done) => {
    finish = done;
  });
  let sessions = [session];
  peer = codePeer({
    listTerminals: async () => sessions,
    attachTerminal: async (input) => {
      calls.push(input);
      return streams();
    },
    writeTerminal: async (input) => {
      writes.push(input);
      return ok();
    },
    closeTerminal: async (input) => {
      calls.push(input);
      sessions = [];
      return ok();
    },
    resizeTerminal: async (input) => {
      calls.push(input);
      return ok();
    },
  });
  const page = render(<TerminalSessions worktree={worktree} />, { wrapper: Wrapper });
  await waitFor(() => expect(display.write).toHaveBeenCalledWith('screen'));
  expect(display.writable()).toBe(false);
  display.type('premature');
  expect(writes).toEqual([]);
  await act(async () => {
    finish();
  });
  await waitFor(() => {
    expect(display.write).toHaveBeenCalledWith('next');
    expect(display.writable()).toBe(true);
  });
  expect(calls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: session.id, generation: 4 }),
      expect.objectContaining({ id: session.id, cols: 124, rows: 22 }),
    ]),
  );
  await act(async () => {
    display.type('manual');
  });
  await waitFor(() => expect(writes).toEqual([{ id: session.id, data: 'manual' }]));
  fireEvent.click(screen.getByRole('button', { name: 'terminal.clear' }));
  expect(display.clear).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'terminal.close' }));
  const dialog = await screen.findByRole('dialog');
  expect(screen.getAllByText(session.title)).not.toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('button', { name: 'common:actions.close' }));
  await screen.findByText('terminal.empty');
  page.unmount();
  expect(display.dispose).toHaveBeenCalledOnce();
});

it.each([4, undefined])(
  'L20 §9.7: a replacement shell needs its own stop confirmation after generation %s',
  async (previous) => {
    const killTerminal = vi.fn(async () => ok());
    peer = codePeer({
      attachTerminal: async () => streams(),
      resizeTerminal: async () => ok(),
      killTerminal,
    });
    const pane = (generation: number | undefined, state: TerminalView['state'] = 'running') => (
      <TerminalPane session={{ ...session, state, generation }} active refresh={vi.fn()} />
    );
    const page = render(pane(previous), { wrapper: Wrapper });
    const ask = () => fireEvent.click(screen.getByRole('button', { name: 'terminal.kill' }));
    ask();
    await screen.findByRole('dialog');
    if (previous === undefined) {
      page.rerender(pane(undefined, 'starting'));
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    page.rerender(pane(5));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(killTerminal).not.toHaveBeenCalled();
    ask();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'terminal.kill' }));
    await waitFor(() => expect(killTerminal).toHaveBeenCalledOnce());
  },
);

it('L20 AC 38: opens only the specified sign-in PTY and never submits the installer prefill', async () => {
  const writes = vi.fn();
  const login = {
    ...session,
    id: fixtureId('trm', 'signin'),
    kind: 'signin' as const,
    title: 'Login',
    hostId: fixtureId('hst', 'target'),
    signInNotices: [
      {
        code: 'runtime.sign_in_port_busy' as const,
        params: { port: 1455, deviceCommand: 'codex login --device-auth' as const },
      },
      { code: 'runtime.sign_in_port_busy' as const, params: { port: 2345 } },
    ],
  };
  const attached: string[] = [];
  peer = codePeer({
    listTerminals: async () => [session, login],
    attachTerminal: async ({ id }) => {
      attached.push(id);
      return streams();
    },
    writeTerminal: async (input) => {
      writes(input);
      return ok();
    },
    resizeTerminal: async () => ok(),
  });
  const close = vi.fn();
  const view = render(<RuntimeTerminal terminalId={session.id} onClose={close} />, {
    wrapper: Wrapper,
  });
  await screen.findByText('terminal.missing');
  expect(attached).toEqual([]);
  view.rerender(<RuntimeTerminal terminalId={login.id} onClose={close} />);
  await waitFor(() => expect(display.write).toHaveBeenCalledWith('screen'));
  expect(attached).toEqual([login.id]);
  const notices = screen.getAllByRole('alert');
  expect(notices).toHaveLength(2);
  if (!notices[0] || !notices[1]) throw new Error('Missing login callback alerts');
  expect(within(notices[0]).getByText('codex login --device-auth')).toBeVisible();
  expect(within(notices[1]).queryByText('codex login --device-auth')).toBeNull();
  expect(display.write).not.toHaveBeenCalledWith(expect.stringContaining('codex login'));
  expect(writes).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'terminal.restart' })).toBeNull();
  view.unmount();
  expect(close).not.toHaveBeenCalled();
});

it('L20 AC 20,29: a lost host accepts no keystrokes and only an exited user terminal can restart', async () => {
  const writes = vi.fn();
  const restarts = vi.fn();
  const stop = vi.fn(async () => ({ ended: 1 }));
  vi.spyOn(grants, 'useEndInputGrant').mockReturnValue({
    run: stop,
    state: 'idle',
    error: undefined,
  });
  const device = {
    deviceId: fixtureId('dev', 'one'),
    deviceName: 'Tablet',
    until: '2100-10-20T00:00:00Z',
  };
  const refresh = vi.fn(async () => undefined);
  const hostId = fixtureId('hst', 'remote');
  peer = codePeer(
    {
      attachTerminal: async () => streams(),
      writeTerminal: async (input) => {
        writes(input);
        return ok();
      },
      resizeTerminal: async () => ok(),
      restartTerminal: async (input) => {
        restarts(input);
        return { value: { ...session, hostId }, changeSeq: 1 };
      },
    },
    { list: async () => [{ id: hostId, name: 'Demo host', status: 'offline', kind: 'ssh' }] },
  );
  const pane = (state: TerminalView['state'], kind: TerminalView['kind'] = 'user') => (
    <TerminalPane
      session={{ ...session, hostId, kind, state, remoteInput: [device] }}
      active
      refresh={refresh}
    />
  );
  const page = render(pane('lost'), { wrapper: Wrapper });
  await waitFor(() => expect(display.write).toHaveBeenCalledWith('next'));
  await screen.findByText('terminal.reconnectHost');
  display.type('stay local');
  expect(writes).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'terminal.stop' }));
  await waitFor(() => expect(stop).toHaveBeenCalledWith({ terminalId: session.id }));
  expect(screen.queryByRole('button', { name: 'terminal.restart' })).toBeNull();
  page.rerender(pane('exited', 'setup'));
  expect(screen.queryByRole('button', { name: 'terminal.restart' })).toBeNull();
  page.rerender(pane('exited'));
  fireEvent.click(screen.getByRole('button', { name: 'terminal.restart' }));
  await waitFor(() =>
    expect(restarts).toHaveBeenCalledWith(expect.objectContaining({ id: session.id })),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});

it('L20 §9.7: opens a requested script session only in its worktree and keeps the second pane independent', async () => {
  const script: TerminalView = {
    ...session,
    id: fixtureId('trm', 'script'),
    title: 'setup step',
    kind: 'setup',
  };
  const other = {
    ...session,
    id: fixtureId('trm', 'other'),
    title: 'elsewhere',
    worktreeId: fixtureId('wtr', 'other'),
  };
  const attached: string[] = [];
  peer = codePeer({
    listTerminals: async () => [session, script, other],
    attachTerminal: async ({ id }) => {
      attached.push(id);
      return streams();
    },
    resizeTerminal: async () => ok(),
  });
  const view = render(
    <DataLayerProvider layer={peer.layer}>
      <MemoryRouter initialEntries={['/?terminal=' + script.id]}>
        <TooltipProvider>
          <TerminalSessions worktree={worktree} />
        </TooltipProvider>
      </MemoryRouter>
    </DataLayerProvider>,
  );
  await waitFor(() => expect(attached).toEqual([script.id]));
  expect(screen.queryByText('elsewhere')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'terminal.split' }));
  await waitFor(() => expect(attached).toEqual([script.id, session.id]));
  fireEvent.click(screen.getByRole('button', { name: 'terminal.split' }));
  await waitFor(() => expect(display.dispose).toHaveBeenCalledOnce());
  view.unmount();
  expect(display.dispose).toHaveBeenCalledTimes(2);
});

it('L20 §9.7: creation and rename refresh the worktree list and never fabricate a session', async () => {
  let sessions: TerminalView[] = [];
  const calls: unknown[] = [];
  peer = codePeer({
    listTerminals: async () => sessions,
    createTerminal: async (input) => {
      calls.push(input);
      sessions = [session];
      return { value: session, changeSeq: 1 };
    },
    renameTerminal: async (input) => {
      calls.push(input);
      sessions = [{ ...session, title: input.title }];
      return ok();
    },
    attachTerminal: async () => streams(),
    resizeTerminal: async () => ok(),
  });
  render(<TerminalSessions worktree={worktree} />, { wrapper: Wrapper });
  fireEvent.click(await screen.findByText('terminal.empty'));
  fireEvent.click(await screen.findByRole('button', { name: 'terminal.rename' }));
  const field = await screen.findByRole('textbox', { name: 'terminal.rename' });
  fireEvent.change(field, { target: { value: 'new name' } });
  fireEvent.submit(field);
  await screen.findByRole('button', { name: 'new name' });
  expect(calls).toMatchObject([
    { worktreeId: worktree.id, cols: 80, rows: 24 },
    { id: session.id, title: 'new name' },
  ]);
});

it.each([
  [null, 'terminal.ended'],
  [0, 'terminal.exit'],
  [1, 'terminal.exit'],
])('R5794: an ended terminal with exit code %s says %s', (exitCode, text) => {
  peer = codePeer({ attachTerminal: async () => streams(), resizeTerminal: async () => ok() });
  render(
    <TerminalPane session={{ ...session, state: 'exited', exitCode }} active refresh={vi.fn()} />,
    { wrapper: Wrapper },
  );
  expect(screen.getAllByText(text)).toHaveLength(1);
});

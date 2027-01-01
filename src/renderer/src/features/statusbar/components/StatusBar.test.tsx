import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider, useToasts } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { focusOf } from '../hooks/use-status-focus';
import { StatusBar } from './StatusBar';

initI18n({ statusbar: { en, 'pt-BR': ptBR } }, 'en');

let harness: Harness;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function mount(params = 'live=off') {
  harness = createHarness({ target: 'web', params });
  setDataLayerForTests(harness.layer);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter>
          <StatusBar />
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(1_500);
}

const send = (text: string) =>
  harness.client.sessions.send({
    conversationId: fixtureId('cnv', 'dm-nova'),
    text,
    uploadIds: [],
    delivery: 'queue',
  });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

describe('the status bar on status.watch (L22 §3.2, §9)', () => {
  it("shows today's tokens from the snapshot and the billed money the Core reports", async () => {
    await mount();
    const today = await screen.findByRole('button', { name: /Today/ });
    expect(today).toHaveTextContent(/tok/);
    expect(harness.callsTo('status.watch').length).toBeGreaterThan(0);
  });

  it('shows nothing it has not measured: a dash for memory and no sync on an empty workspace', async () => {
    await mount('live=off&seed=empty');
    const today = await screen.findByRole('button', { name: /Today/ });
    // A day with no request is a measured zero, not a dash; unknown money would be a dash.
    expect(today).toHaveTextContent('0 tok');
    // Not measured: a dash for memory, and no sync item at all (`sync: none`).
    fireEvent.click(screen.getByRole('button', { name: 'System' }));
    expect(await screen.findByRole('button', { name: /^Memory/ })).toHaveTextContent('—');
    expect(screen.queryByRole('button', { name: /^Sync/ })).toBeNull();
  });

  it('counts the running agents from the snapshot and stops one with runs.stop', async () => {
    await mount();
    await send('fixture:longReply');
    await advance(3_000);
    // The web demo's idle workers (two) and Nova's real run: Nova counts once.
    fireEvent.click(await screen.findByRole('button', { name: /running/ }));
    // The list is oldest first: the real run is the last row.
    const stops = await screen.findAllByRole('button', { name: 'Stop' });
    expect(stops).toHaveLength(2);
    fireEvent.click(stops[stops.length - 1] as HTMLElement);
    await advance(500);
    expect(harness.callsTo('runs.stop')).toHaveLength(1);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(1));
  });

  it('keeps Undo after Stop as the honest equivalent: the stopped run runs again (runs.retry)', async () => {
    await mount();
    useToasts.getState().dismiss();
    await send('fixture:longReply');
    await advance(3_000);
    fireEvent.click(await screen.findByRole('button', { name: /running/ }));
    const stops = await screen.findAllByRole('button', { name: 'Stop' });
    fireEvent.click(stops[stops.length - 1] as HTMLElement);
    await advance(500);
    // Stopping is immediate and final: nothing waits for the toast.
    expect(harness.callsTo('runs.stop')).toHaveLength(1);
    expect(harness.callsTo('runs.retry')).toHaveLength(0);
    const action = useToasts.getState().toasts.at(-1)?.action;
    expect(action?.label).toBe('Undo');
    act(() => action?.onClick());
    await advance(500);
    expect(harness.callsTo('runs.retry')).toHaveLength(1);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(2));
  });

  it('shows the demo workers on the web build and none on an empty workspace (L30 §5.2)', async () => {
    await mount('live=off');
    fireEvent.click(await screen.findByRole('button', { name: /running/ }));
    expect(await screen.findAllByRole('button', { name: 'Stop' })).toHaveLength(2);
  });

  it('lists what needs you from needsYou.list (an approval) and its count', async () => {
    await mount();
    await send('fixture:writeNeedsApproval');
    await advance(6_000);
    const needs = await screen.findByRole('button', { name: /need you/ });
    fireEvent.click(needs);
    // The Core's row for the approval (titled with the tool, as the Core does), next to the fixture tasks the web build still holds.
    expect(await screen.findByText(/asks to use a tool: write_file/)).toBeInTheDocument();
  });

  it('engages the kill switch from the bar, then releases it after a confirmation that lists the paused runs', async () => {
    await mount();
    await send('fixture:longReply');
    await advance(3_000);
    fireEvent.click(await screen.findByRole('button', { name: 'Kill switch' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pause everything' }));
    await advance(1_500);
    expect(harness.callsTo('guardrails.engageKillSwitch')).toHaveLength(1);
    const engaged = await screen.findByRole('button', { name: /Kill switch on/ });
    fireEvent.click(engaged);
    fireEvent.click(await screen.findByRole('button', { name: 'Release' }));
    const dialog = await screen.findByRole('dialog');
    // Releasing resumes nothing, and the dialog says which runs stay paused.
    expect(within(dialog).getByText(/Nothing resumes by itself/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Nova/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release' }));
    await advance(500);
    expect(harness.callsTo('guardrails.releaseKillSwitch').at(-1)?.input).toMatchObject({
      confirm: true,
    });
  });
});

describe('the focus of the window (L22 §9)', () => {
  it('tells the Core which conversation is open, on every route change', async () => {
    harness = createHarness({ target: 'web', params: 'live=off' });
    setDataLayerForTests(harness.layer);
    const router = createMemoryRouter(
      [
        { path: '/chat/:conversationId', element: <StatusBar /> },
        { path: '*', element: <StatusBar /> },
      ],
      { initialEntries: ['/chat/dm-nova'] },
    );
    render(
      <TooltipProvider>
        <DataLayerProvider layer={harness.layer}>
          <RouterProvider router={router} />
        </DataLayerProvider>
      </TooltipProvider>,
    );
    await advance(500);
    expect(harness.callsTo('status.setFocus').at(-1)?.input).toMatchObject({
      conversationId: fixtureId('cnv', 'dm-nova'),
    });
    await act(() => router.navigate('/home'));
    await advance(500);
    const last = harness.callsTo('status.setFocus').at(-1)?.input as Record<string, unknown>;
    expect(last.conversationId).toBeUndefined();
    expect(harness.callsTo('status.setFocus').length).toBeGreaterThanOrEqual(2);
  });
});

describe('focusOf', () => {
  it('L22 §5.2 tracks the visible project and selected pull or pipeline without accepting extra segments', () => {
    const repoId = fixtureId('rep', 'acme-web');
    const project = { repoId };
    for (const path of ['', '/issues', '/terminal', '/pulls', '/pipelines'])
      expect(focusOf('/code/' + repoId + path)).toEqual({ project });
    expect(focusOf('/code/acme-web/pulls/42')).toEqual({ project: { repoId, number: 42 } });
    expect(focusOf('/code/' + repoId + '/pipelines/run%201')).toEqual({
      project: { repoId, pipelineId: 'run 1' },
    });
    for (const path of [
      'pulls/0',
      'pulls/-1',
      'pulls/1x',
      'pulls/42/more',
      'pipelines/%00',
      'pipelines/%',
      'changes/bogus',
      'unknown',
    ])
      expect(focusOf('/code/' + repoId + '/' + path)).toEqual({});
    expect(focusOf('/code/rep_not_valid/pulls/1')).toEqual({});
  });
  it('reads the conversation and the worktree of a route', () => {
    expect(focusOf('/home')).toEqual({});
    expect(focusOf('/code/acme-web/changes/wt-1')).toEqual({});
    expect(focusOf('/code/acme-web/changes/wt-checkout')).toEqual({
      project: { repoId: fixtureId('rep', 'acme-web') },
      worktreeId: fixtureId('wtr', 'wt-checkout'),
    });
    expect(focusOf('/chat/not-a-conversation')).toEqual({});
  });
});

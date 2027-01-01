import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { StatusBar } from '../components/StatusBar';

initI18n({ statusbar: { en, 'pt-BR': ptBR } }, 'en');
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

async function bar(path: string) {
  const harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter initialEntries={[path]}>
          <StatusBar />
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(1_500);
  return harness;
}

it('R4666: tells a Core that started again what the window shows', async () => {
  const harness = await bar('/chat/dm-nova');
  const focusBefore = harness.callsTo('status.setFocus');
  expect(focusBefore.length).toBe(1);
  expect(focusBefore[0]?.input).toMatchObject({ conversationId: expect.stringMatching(/^cnv_/) });
  const watchesBefore = harness.callsTo('status.watch').length;

  // The port drops and a new one arrives (same data, next epoch).
  harness.transport.close();
  await advance(200);
  harness.transport.open(harness.client, 2);
  await advance(3_000);

  expect(harness.callsTo('status.watch').length).toBeGreaterThan(watchesBefore);
  const last = harness.calls.findLastIndex((call) => call.path === 'status.watch');
  const focusAfter = harness.calls.slice(last).filter((call) => call.path === 'status.setFocus');
  const { clientId, conversationId } = focusBefore[0]?.input as Record<string, unknown>;
  expect(focusAfter).toMatchObject([{ input: { clientId, conversationId } }]);
});

it('R4730: a stream opened again on a live connection says what the window shows', async () => {
  const harness = await bar('/chat/dm-nova');
  const { conversationId } = harness.callsTo('status.setFocus')[0]?.input as Record<string, string>;
  const watches = () => harness.callsTo('status.watch').map((call) => call.input);
  expect(watches()).toMatchObject([{ focus: { conversationId } }]);

  // After a `resync` of the change feed.
  harness.layer.streams.reopenAll();
  await advance(3_000);
  expect(watches()).toHaveLength(2);
  // No frame for 45 seconds: the window is quiet or hidden.
  await advance(50_000);
  expect(watches().length).toBeGreaterThan(2);
  expect(harness.layer.connection.current.state).toBe('ready');
  for (const input of watches()) expect(input).toMatchObject({ focus: { conversationId } });
});

it('R4730: a stream opened again says that the memory popover is open', async () => {
  const harness = await bar('/chat/dm-nova');
  fireEvent.click(screen.getByRole('button', { name: /^System/ }));
  await advance(500);
  fireEvent.click(screen.getByRole('button', { name: /^Memory/ }));
  await advance(500);
  const told = () => harness.callsTo('status.setVisibility').length;
  const before = told();
  harness.layer.streams.reopenAll();
  await advance(3_000);
  expect(told()).toBe(before + 1);
  expect(harness.callsTo('status.setVisibility').at(-1)?.input).toMatchObject({ detail: 'memory' });
});

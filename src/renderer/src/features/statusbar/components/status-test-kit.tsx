import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, type StatusSnapshotEntity } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  createMockCore,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { StatusBar } from './StatusBar';

/** The bar over a `status.watch` that a test controls. Not shipped. */
export interface FixedBar {
  harness: Harness;
  /** Sends whole fields, as the Core does. */
  patch: (fields: Partial<StatusSnapshotEntity>) => Promise<void>;
}

/** Where a button led. */
const Path = () => <output data-testid="path">{useLocation().pathname}</output>;

export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** Opens the list of what this computer and its services do. */
export async function openSystem() {
  fireEvent.click(await screen.findByRole('button', { name: /^System/ }));
  await advance(300);
}

export async function mountFixedBar(
  fields: Partial<StatusSnapshotEntity>,
  params = 'live=off',
): Promise<FixedBar> {
  let seq = 1;
  const waiting: Partial<StatusSnapshotEntity>[] = [];
  let wake = () => {};
  const harness = createHarness({
    target: 'web',
    core: createMockCore({ params: new URLSearchParams(params) }),
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'status.watch'
          ? call
          : async (_input, options) =>
              (async function* () {
                yield { seq, full: { ...core.sim.status.snapshot(), ...fields } };
                while (!options?.signal?.aborted) {
                  const next = waiting.shift();
                  if (next) yield { seq: ++seq, patch: next };
                  else await new Promise<void>((resolve) => (wake = resolve));
                }
              })(),
      ),
  });
  setDataLayerForTests(harness.layer);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter>
          <StatusBar />
          <Path />
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(500);
  return {
    harness,
    patch: async (next) => {
      waiting.push(next);
      wake();
      await advance(300);
    },
  };
}

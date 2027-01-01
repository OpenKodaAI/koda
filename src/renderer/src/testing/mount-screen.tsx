import { act, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  withoutCapabilities,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { RightPanelProvider } from '@/shared/layout';

export interface MountOptions {
  /** Path in the address and the pattern of the route that shows the screen. */
  at?: string;
  route?: string;
  /** Query of the mock Core, such as `live=off&seed=empty`. */
  params?: string;
  /** Procedures that this Core does not serve: its hello leaves them out. */
  missing?: string[];
  /** A test changes one fact of the mock Core's own answer. */
  answers?: Record<string, (answer: never, input: never) => unknown>;
  /** A procedure whose real answer needs a vendor, which the mock Core does not have. */
  instead?: Record<string, ((input: unknown) => unknown) | undefined>;
  /** The error that a procedure answers in place of running; read at each call. */
  refusal?: (path: string) => Error | undefined;
}

export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** One screen on the mock Core, with fake timers set by the test. Not shipped. */
export async function mountScreen(
  screen: ReactNode,
  {
    at = '/',
    route = '*',
    params = 'live=off',
    missing = [],
    answers = {},
    instead = {},
    refusal,
  }: MountOptions = {},
): Promise<Harness> {
  const harness = createHarness({
    target: 'web',
    params,
    client: (core) =>
      wrapClient(withoutCapabilities(...missing)(core), (path, call) => async (input, options) => {
        const refused = refusal?.(path);
        if (refused) throw refused;
        const given = instead[path];
        if (given) return given(input);
        const answer = await call(input, options);
        const change = answers[path];
        return change ? change(answer as never, input as never) : answer;
      }),
  });
  setDataLayerForTests(harness.layer);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter initialEntries={[at]}>
          <RightPanelProvider>
            <Routes>
              <Route path={route} element={screen} />
              <Route path="*" element={<p>elsewhere</p>} />
            </Routes>
          </RightPanelProvider>
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(1_000);
  return harness;
}

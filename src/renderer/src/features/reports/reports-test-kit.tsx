import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import type { UsageReport } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  createMockCore,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { RightPanelProvider } from '@/shared/layout';
import { ReportsPage } from './components/ReportsPage';

/** Overrides of what a procedure answers: a test changes one fact of the ledger's own answer. */
export type Answers = Record<string, (answer: never, input: never) => unknown>;

export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The Reports page on the mock Core. Not shipped. */
export async function mountReports(
  answers: Answers = {},
  params = 'live=off',
  /** The error a procedure answers with instead of running; read at each call. */
  refusal: (path: string) => Error | undefined = () => undefined,
): Promise<Harness> {
  const harness = createHarness({
    target: 'web',
    core: createMockCore({ params: new URLSearchParams(params) }),
    client: (core) =>
      wrapClient(core.client, (path, call) => {
        const change = answers[path];
        return async (input, options) => {
          const refused = refusal(path);
          if (refused) throw refused;
          const answer = await call(input, options);
          return change ? change(answer as never, input as never) : answer;
        };
      }),
  });
  setDataLayerForTests(harness.layer);
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter>
          <RightPanelProvider>
            <ReportsPage />
          </RightPanelProvider>
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(1_000);
  return harness;
}

/** The report with some of its totals changed. */
export const withTotals =
  (over: Partial<UsageReport['totals']>) =>
  (report: UsageReport): UsageReport => ({ ...report, totals: { ...report.totals, ...over } });

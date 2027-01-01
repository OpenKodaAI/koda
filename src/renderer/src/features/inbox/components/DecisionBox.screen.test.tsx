import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { computerFeature } from '@/features/computer';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  startComputer,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { flushHeldAnswers, resetAnswers } from '@/shared/lib/deferred-answers';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { entry } from '../lib/test-entry';
import { DecisionBox } from './DecisionBox';

// A test cannot make an event that the browser trusts, so that part is replaced, and the clock
// of the event with the fake one.
vi.mock('@/features/computer/lib/click-time', async (load) => {
  const real = await load<{ clickTime: (press: object) => number | undefined }>();
  return {
    clickTime: ({ detail }: { detail: number }) =>
      real.clickTime({ isTrusted: true, detail, timeStamp: performance.now() }),
  };
});

initI18n({ inbox: { en, 'pt-BR': pt }, computer: computerFeature.locales }, 'en');
const approvalId = fixtureId('apr', 'in-4');
let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({ target: 'web' });
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  resetAnswers();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

it('L09 §9: the inbox says the rule of "Always allow" before the answer', async () => {
  const { approvals } = harness.core.sim;
  const options = ['allow-once' as const, 'always-allow' as const, 'deny' as const];
  const row = { ...approvals.get(approvalId), options, alwaysOffered: true };
  const { agentId } = row;
  vi.spyOn(approvals, 'get').mockReturnValue({
    ...row,
    proposedRule: { agentId, effect: 'allow', matcher: { kind: 'tool' }, toolName: 'code_merge' },
  });
  const decision = { approvalId, options };
  const item = { ...entry({ kind: 'decision', waiting: true, approvalId }), decision };
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <DecisionBox item={item} />
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByRole('button', { name: /^Always allow/ })).toBeVisible();
  expect(screen.getByText(/saves a rule for this agent: Use code_merge$/)).toBeVisible();
});

it('L23 AC 36: the inbox answers with a click only, and sends its time', async () => {
  startComputer(harness, 'desktop');
  const decision = { approvalId, options: ['allow-once' as const, 'deny' as const] };
  const item = { ...entry({ kind: 'decision', waiting: true, approvalId }), decision };
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <DecisionBox item={item} />
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByRole('note')).toHaveTextContent('End the session, then answer');
  const deny = screen.getByRole('button', { name: 'Deny' });
  expect(deny).toHaveAccessibleDescription('Only a click with the pointer answers now');

  fireEvent.click(deny, { detail: 0 });
  await act(() => flushHeldAnswers());
  expect(harness.callsTo('approvals.answer')).toEqual([]);

  fireEvent.click(deny, { detail: 1 });
  await act(() => flushHeldAnswers());
  expect(harness.callsTo('approvals.answer').map(({ input }) => input)).toEqual([
    expect.objectContaining({ approvalId, answer: 'deny', clickAt: expect.any(Number) }),
  ]);
});

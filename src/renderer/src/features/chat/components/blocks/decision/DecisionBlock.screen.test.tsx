import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { computerFeature } from '@/features/computer';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, startComputer, type Harness } from '@/services/data/test-harness';
import { i18n, initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { flushHeldAnswers, resetAnswers } from '@/shared/lib/deferred-answers';
import chatEn from '../../../i18n/en.json';
import chatPtBR from '../../../i18n/pt-BR.json';
import type { DecisionBlockData } from '../types';
import { DecisionBlock } from './DecisionBlock';

// A test cannot make an event that the browser trusts, so that part is replaced, and the clock
// of the event with the fake one.
vi.mock('@/features/computer/lib/click-time', async (load) => {
  const real = await load<{ clickTime: (press: object) => number | undefined }>();
  return {
    clickTime: ({ detail }: { detail: number }) =>
      real.clickTime({ isTrusted: true, detail, timeStamp: performance.now() }),
  };
});

initI18n({ chat: { en: chatEn, 'pt-BR': chatPtBR }, computer: allWords(computerFeature) }, 'en');

const block: DecisionBlockData = {
  type: 'decision',
  id: 'apr_01JM0CK0000000000000000001',
  title: 'Allow computer?',
  options: [
    { id: 'allow-once', label: 'Allow once', recommended: true },
    { id: 'deny', label: 'Deny', tone: 'danger' },
  ],
};
let harness: Harness;
const onAnswer = vi.fn(() => Promise.resolve(true));
const settle = () => act(() => vi.advanceTimersByTimeAsync(1_000));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness();
  setDataLayerForTests(harness.layer);
});
afterEach(async () => {
  resetAnswers();
  onAnswer.mockClear();
  setDataLayerForTests(undefined);
  await act(() => i18n.changeLanguage('en'));
  vi.useRealTimers();
});

async function show(next: Partial<DecisionBlockData> = {}) {
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <DecisionBlock block={{ ...block, ...next }} onAnswer={onAnswer} />
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await settle();
  return screen.getByRole('button', { name: /Allow once/ });
}

describe('an approval while an agent has the screen', () => {
  it('L23 AC 36: a click answers with its time', async () => {
    startComputer(harness, 'desktop');
    const allow = await show();
    const before = Date.now();
    fireEvent.click(allow, { detail: 1 });
    await act(() => flushHeldAnswers());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('allow-once', expect.any(Number));
    const [, clickAt] = onAnswer.mock.calls[0] as unknown as [string, number];
    expect(Math.abs(clickAt - before)).toBeLessThan(1_000);
  });

  it('L23 AC 36: Enter, Space, a number and a script answer nothing, and the card says why', async () => {
    const { agent } = startComputer(harness, 'desktop');
    const allow = await show();
    expect(screen.getByRole('note')).toHaveTextContent(`${agent.name} controls the screen`);
    expect(allow).toHaveAccessibleDescription('Only a click with the pointer answers now');
    expect(allow).not.toHaveAttribute('aria-keyshortcuts');
    fireEvent.keyDown(allow, { key: '1' });
    fireEvent.click(allow, { detail: 0 });
    await act(() => flushHeldAnswers());
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Not sent.');
  });

  it('L23 AC 36: without a pointer the person ends the session, and then the keyboard answers', async () => {
    startComputer(harness, 'desktop');
    const allow = await show();
    fireEvent.click(screen.getByRole('button', { name: 'End the session' }), { detail: 0 });
    await settle();
    expect(harness.core.state.computer.live()).toEqual([]);
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(allow, { detail: 0 });
    await act(() => flushHeldAnswers());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('allow-once');
  });

  it('L23 AC 36: the card says it in Portuguese too', async () => {
    await act(() => i18n.changeLanguage('pt-BR'));
    startComputer(harness, 'desktop');
    await show();
    expect(screen.getByRole('note')).toHaveTextContent('Só um clique com o mouse');
    expect(screen.getByRole('button', { name: 'Encerrar a sessão' })).toBeVisible();
  });

  it('L23 §5.5: the question that starts the session takes the keyboard', async () => {
    const { session, computer } = startComputer(harness, 'desktop');
    session.view.actionCount = 0;
    computer.set(session, 'awaiting_approval');
    fireEvent.click(await show(), { detail: 0 });
    await act(() => flushHeldAnswers());
    expect(onAnswer).toHaveBeenCalledOnce();
  });

  it('L23 §5.5: a page and a question that the agent wrote have no such rule', async () => {
    startComputer(harness, 'browser');
    fireEvent.click(await show(), { detail: 0 });
    await act(() => flushHeldAnswers());
    expect(onAnswer).toHaveBeenCalledOnce();
  });
});

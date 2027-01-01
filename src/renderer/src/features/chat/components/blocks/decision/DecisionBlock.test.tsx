import { act, fireEvent, render, screen } from '@testing-library/react';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { flushHeldAnswers, resetAnswers } from '@/shared/lib/deferred-answers';
import chatEn from '../../../i18n/en.json';
import chatPtBR from '../../../i18n/pt-BR.json';
import type { DecisionBlockData } from '../types';
import { DecisionBlock, UNDO_MS } from './DecisionBlock';

initI18n({ chat: { en: chatEn, 'pt-BR': chatPtBR } }, 'en');

const block: DecisionBlockData = {
  type: 'decision',
  id: 'd1',
  title: 'Merge #412?',
  options: [
    { id: 'merge', label: 'Merge now', recommended: true },
    { id: 'hold', label: 'Hold', tone: 'danger' },
  ],
};

const renderDecision = (props: Partial<Parameters<typeof DecisionBlock>[0]> = {}) =>
  render(
    <TooltipProvider>
      <DecisionBlock block={block} {...props} />
    </TooltipProvider>,
  );

describe('DecisionBlock', () => {
  it.each([true, false])(
    'L09 §9: the rule of "Always allow" is read before the answer (compact %s)',
    (compact) => {
      const rule = 'Always allow saves a rule for this agent: Write docs/**';
      const options = [
        { id: 'allow-once', label: 'Allow once' },
        { id: 'always-allow', label: 'Always allow', description: rule },
      ];
      const { unmount } = renderDecision({ compact, block: { ...block, id: 'apr_9', options } });
      expect(screen.getByText(rule)).toBeVisible();
      expect(screen.getByRole('button', { name: /^Always allow/ })).toHaveAccessibleDescription(
        rule,
      );
      unmount();
      // An option that an agent wrote has no such line.
      renderDecision({ compact, block: { ...block, options } });
      expect(screen.queryByText(rule)).toBeNull();
    },
  );

  it('L23 §5.5, §5.11: the pinned card shows what the person answers, when that is in the rows', () => {
    const details = [
      { label: 'Full control of that computer', value: '' },
      { label: 'Site', value: 'https://example.com' },
    ];
    const { unmount } = renderDecision({ compact: true, block: { ...block, details } });
    expect(screen.queryByText('https://example.com')).toBeNull();
    unmount();
    renderDecision({ compact: true, facts: true, block: { ...block, details } });
    expect(screen.getByText('https://example.com')).toBeVisible();
    expect(screen.getByText('Full control of that computer').tagName).toBe('P');
  });

  it.each([true, false])(
    'L20 AC 21: Bitbucket warning and full SHA remain visible before choosing a merge (compact %s)',
    (compact) => {
      const warning = 'Bitbucket may merge a newer commit if the branch changes.';
      const value = 'squash · ' + 'a'.repeat(64) + ' · org/project #3';
      const target = 'bitbucket.org/org/project #3 → main @ ' + 'a'.repeat(64) + ' (squash)';
      renderDecision({
        compact,
        warning: <span>Session safeguard</span>,
        block: {
          ...block,
          id: 'apr_3',
          title: compact ? 'Allow pr_merge?' : 'pending.approval.tool',
          details: [
            { label: 'guardrails.detail.tool', value: 'pr_merge' },
            { label: 'guardrails.detail.target', value: target },
            { label: compact ? warning : 'guardrails.detail.nonAtomicHead', value },
            { label: 'No sandbox', value: 'Unconfined command' },
          ],
        },
      });
      expect(screen.getByText('Session safeguard')).toBeInTheDocument();
      expect(screen.getByText(warning)).toBeInTheDocument();
      expect(screen.getByText('Unconfined command')).toBeVisible();
      expect(screen.getByText(value)).toHaveClass('break-all');
      expect(screen.getByText(value).closest('[class*="line-clamp"]')).toBeNull();
      if (compact) expect(screen.queryByText('pr_merge')).toBeNull();
      else expect(screen.getByText(target)).toHaveClass('wrap-anywhere');
    },
  );

  it('translates the message keys of an approval block the Core projected', () => {
    const projected: DecisionBlockData = {
      type: 'decision',
      id: 'apr_1',
      title: 'pending.approval.tool',
      details: [{ label: 'guardrails.detail.tool', value: 'write_file' }],
      options: [
        { id: 'allow-once', label: 'pending.option.allow-once', recommended: true },
        { id: 'deny', label: 'pending.option.deny', tone: 'danger' },
      ],
    };
    renderDecision({ block: projected });
    expect(screen.getByRole('heading', { name: 'Allow write_file?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Allow once/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Deny/ })).toBeInTheDocument();
    expect(screen.queryByText(/pending\./)).toBeNull();
  });

  it.each([true, false])(
    'L09 §5.10: the execution warning appears once with its full text (compact %s)',
    (compact) => {
      const text = 'This command can change everything you can.';
      renderDecision({
        compact,
        block: {
          ...block,
          id: 'apr_shell',
          title: 'Allow shell?',
          details: [
            { label: 'Tool', value: 'shell' },
            { label: 'No sandbox', value: text },
          ],
        },
      });
      expect(screen.getByText('No sandbox')).toBeVisible();
      expect(screen.getByText(text).closest('[class*="line-clamp"]')).toBeNull();
      if (compact) expect(screen.queryByText('Tool')).toBeNull();
    },
  );

  it('L09 §5.10: a regular compact decision cannot display a sandbox warning from a matching label', () => {
    renderDecision({
      compact: true,
      block: { ...block, details: [{ label: 'No sandbox', value: 'synthetic' }] },
    });
    expect(screen.queryByText('No sandbox')).toBeNull();
  });

  it('shows an approval that closed without an answer as expired, not as pending', () => {
    renderDecision({
      block: {
        type: 'decision',
        id: 'apr_2',
        title: 'pending.approval.tool',
        details: [{ label: 'guardrails.detail.tool', value: 'write_file' }],
        options: [{ id: 'allow-once', label: 'pending.option.allow-once' }],
        resolvedOptionId: 'expired',
      },
    });
    expect(screen.getByText('Expired', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Allow once/ })).toBeNull();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetAnswers();
  });

  it('resolves to one line and undoes back to the options', () => {
    renderDecision();
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    expect(screen.getByText('Merge now', { selector: 'strong' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('button', { name: /Merge now/ })).toBeInTheDocument();
  });

  it('answers through the Core after the undo window: the choice and Undo show at once', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    renderDecision({ onAnswer });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    expect(screen.getByText('Merge now', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    // The first answer wins in the Core: nothing is sent while the person can still take it back.
    expect(onAnswer).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('merge');
    // Sent: final, no Undo, and the choice stays until the block arrives resolved.
    const undo = screen.queryByRole('button', { name: 'Undo' });
    expect(undo === null || undo.hasAttribute('inert')).toBe(true);
    expect(screen.getByText('Merge now', { selector: 'strong' })).toBeInTheDocument();
  });

  it('Undo inside the window cancels the send and restores the options', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    renderDecision({ onAnswer });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('button', { name: /Merge now/ })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('sends a held answer as soon as the person leaves (flush), never dropping it', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    renderDecision({ onAnswer });
    fireEvent.click(screen.getByRole('button', { name: /Hold/ }));
    expect(onAnswer).not.toHaveBeenCalled();
    await act(() => flushHeldAnswers());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('hold');
    // Nothing is sent twice when the window closes later.
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it('sends a held answer when the page is hidden or unloads', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    renderDecision({ onAnswer });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('merge');
  });

  it('honours the deadline in the transcript before an approval list arrives', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    renderDecision({
      onAnswer,
      block: { ...block, id: 'dec_1', expiresAt: new Date(Date.now() + 2_500).toISOString() },
    });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('merge');
  });

  it('sends at once when a request_decision (dec_) expires within the margin', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    renderDecision({ onAnswer, expiresAt: () => new Date(Date.now() + 2_000).toISOString() });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('merge');
  });

  it('drops the held answer when the Core resolved the request meanwhile (expired, other window)', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(true);
    const view = renderDecision({ onAnswer });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    view.rerender(
      <TooltipProvider>
        <DecisionBlock block={{ ...block, resolvedOptionId: 'hold' }} onAnswer={onAnswer} />
      </TooltipProvider>,
    );
    // The real state is shown, and our answer is never sent.
    expect(screen.getByText('Hold', { selector: 'strong' })).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('puts the options back when the Core refuses the answer', async () => {
    vi.useFakeTimers();
    const onAnswer = vi.fn().mockResolvedValue(false);
    renderDecision({ onAnswer });
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
    expect(screen.getByRole('button', { name: /Merge now/ })).toBeInTheDocument();
  });

  it('follows the Core: a block that arrives resolved shows its answer', () => {
    renderDecision({ onAnswer: vi.fn(), block: { ...block, resolvedOptionId: 'hold' } });
    expect(screen.getByText('Hold', { selector: 'strong' })).toBeInTheDocument();
  });

  it('chooses with number keys while focus is inside', () => {
    renderDecision();
    const first = screen.getByRole('button', { name: /Merge now/ });
    first.focus();
    fireEvent.keyDown(first, { key: '2' });
    expect(screen.getByText('Hold', { selector: 'strong' })).toBeInTheDocument();
  });

  it('only offers Undo for a few seconds', () => {
    vi.useFakeTimers();
    renderDecision();
    fireEvent.click(screen.getByRole('button', { name: /Merge now/ }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(UNDO_MS + 50));
    // Gone, or fading out (motion marks exiting elements inert).
    const undo = screen.queryByRole('button', { name: 'Undo' });
    expect(undo === null || undo.hasAttribute('inert')).toBe(true);
  });

  it('is controlled when onChange is given', () => {
    const onChange = vi.fn();
    renderDecision({ onChange });
    fireEvent.click(screen.getByRole('button', { name: /Hold/ }));
    expect(onChange).toHaveBeenCalledWith({ ...block, resolvedOptionId: 'hold' });
    // The parent did not update the block, so the options are still shown.
    expect(screen.getByRole('button', { name: /Merge now/ })).toBeInTheDocument();
  });

  it('shows an already answered decision without Undo', () => {
    renderDecision({ block: { ...block, resolvedOptionId: 'merge' } });
    expect(screen.getByText('Merge now', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});

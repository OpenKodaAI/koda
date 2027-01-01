import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdAnswer, resetAnswers } from '@/shared/lib/deferred-answers';
import { useFlushAnswersOnNavigate } from './use-flush-answers';

function Frame() {
  useFlushAnswersOnNavigate();
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate('/elsewhere')}>
      go
    </button>
  );
}

describe('flushing answers on navigation', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetAnswers();
  });

  it('sends a held answer as soon as the route changes, before the window closes', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(true);
    render(
      <MemoryRouter initialEntries={['/chat/x']}>
        <Routes>
          <Route path="*" element={<Frame />} />
        </Routes>
      </MemoryRouter>,
    );
    holdAnswer('dec_1', { optionId: 'a' }, send);
    expect(send).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'go' })));
    expect(send).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(send).toHaveBeenCalledTimes(1);
  });
});

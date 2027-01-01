import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { initI18n } from '@/shared/i18n';
import { AnswerBar, type Answer } from './AnswerBar';
import { Button } from './Button';

initI18n({}, 'en');

const wide = window.innerWidth;
const resize = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  window.dispatchEvent(new Event('resize'));
};
afterEach(() => resize(wide));

const answer = (id: string, rest: Partial<Answer> = {}): Answer => ({
  id,
  button: <Button key={id}>{id}</Button>,
  ...rest,
});
const approval = [
  answer('once', { lead: true }),
  answer('session', { lasting: true }),
  answer('always', { lasting: true }),
  answer('deny'),
];
const names = () => screen.getAllByRole('button').map((button) => button.textContent);

describe('AnswerBar', () => {
  it('is one row with the note before it on a desk', () => {
    render(<AnswerBar answers={approval} note="Saves a rule." />);
    expect(names()).toEqual(['once', 'session', 'always', 'deny']);
    expect(screen.getByText('Saves a rule.')).toBeVisible();
  });

  it('keeps two answers on a phone, the usual one under the right thumb', () => {
    resize(390);
    render(<AnswerBar answers={approval} note="Saves a rule." />);
    expect(names()).toEqual(['deny', 'once', 'More options']);
    expect(screen.queryByText('Saves a rule.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    // What the person agrees to for later is read before the answers that last.
    expect(screen.getByText('Saves a rule.')).toBeVisible();
    expect(names()).toEqual(['deny', 'once', 'More options', 'session', 'always']);
  });

  it('gives the usual answer a line of its own when there are more', () => {
    resize(390);
    render(<AnswerBar answers={[answer('a'), answer('b', { lead: true }), answer('c')]} />);
    expect(names()).toEqual(['b', 'a', 'c']);
  });
});

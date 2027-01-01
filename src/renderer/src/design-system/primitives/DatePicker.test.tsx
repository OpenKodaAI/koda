import { fireEvent, render, screen } from '@testing-library/react';
import { initI18n } from '@/shared/i18n';
import { DatePicker, monthGrid } from './DatePicker';

describe('monthGrid', () => {
  it('pads the month to whole weeks starting on Sunday', () => {
    const days = monthGrid(2026, 11); // December 2026 starts on a Tuesday
    expect(days).toHaveLength(35);
    expect(days[0]!.getDate()).toBe(29);
    expect(days[2]!.getDate()).toBe(1);
    expect(days[34]!.getMonth()).toBe(0);
  });
});

describe('DatePicker', () => {
  afterEach(() => void initI18n({}, 'en'));

  it('shows the value in the language of the person', () => {
    initI18n({}, 'pt-BR');
    render(<DatePicker value="2026-12-18" onValueChange={() => {}} />);
    expect(screen.getByRole('button')).toHaveTextContent('18 de dez. de 2026');
  });

  it('picks a day from the calendar and clears it', () => {
    const onValueChange = vi.fn();
    render(<DatePicker value="2026-12-18" onValueChange={onValueChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: /December 24, 2026/ }));
    expect(onValueChange).toHaveBeenCalledWith('2026-12-24');
    fireEvent.click(screen.getByRole('button', { name: /Dec 18, 2026/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onValueChange).toHaveBeenLastCalledWith(undefined);
  });
});

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { SegmentedControl } from './SegmentedControl';
import { TooltipProvider } from './Tooltip';

const options = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month', disabled: true },
] as const;

function Harness({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState<string>('day');
  return (
    <SegmentedControl
      aria-label="Range"
      value={value}
      onValueChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      options={[...options]}
    />
  );
}

describe('SegmentedControl', () => {
  it('marks the selected option and changes on click', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(screen.getByRole('radio', { name: 'Day' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'Week' }));
    expect(onChange).toHaveBeenCalledWith('week');
    expect(screen.getByRole('radio', { name: 'Week' })).toHaveAttribute('aria-checked', 'true');
  });

  it('moves with arrow keys, skipping disabled options and wrapping', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    screen.getByRole('radio', { name: 'Day' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Week' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Day' })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'Week' })).toHaveAttribute('aria-checked', 'true');
  });

  it('names why a disabled option is unavailable and keeps it out of reach', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <TooltipProvider delayDuration={0}>
        <SegmentedControl
          aria-label="Method"
          value="key"
          onValueChange={onChange}
          options={[
            { value: 'sub', label: 'Subscription', disabled: true, disabledHint: 'Coming soon' },
            { value: 'key', label: 'API key' },
          ]}
        />
      </TooltipProvider>,
    );
    const sub = screen.getByRole('radio', { name: /^Subscription ?\(Coming soon\)$/ });
    expect(sub).toBeDisabled();
    await user.hover(sub.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Coming soon');
    expect(onChange).not.toHaveBeenCalled();
  });
});

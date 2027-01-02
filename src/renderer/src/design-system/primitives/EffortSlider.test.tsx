import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { ReasoningEffort } from '@/domain';
import {
  effortStepFromRatio,
  isMaximumEffort,
  nearestEffort,
  nextEffortStep,
} from './effort-levels';
import { EffortPill } from './EffortPill';
import { EffortSlider } from './EffortSlider';

const labels: Record<ReasoningEffort, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

const four: ReasoningEffort[] = ['low', 'medium', 'high', 'max'];

interface HarnessProps {
  initial?: ReasoningEffort;
  levels?: ReasoningEffort[];
  onChange?: (next: ReasoningEffort) => void;
}

function Harness({ initial = 'medium', levels = four, onChange }: HarnessProps) {
  const [value, setValue] = useState<ReasoningEffort>(initial);
  return (
    <EffortSlider
      aria-label="Effort"
      labels={labels}
      levels={levels}
      model={{ slug: 'gemini-4-carbon', provider: 'google' }}
      notes={{ ultra: 'Helpers work too.' }}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

const drawing = () => document.querySelector('[data-effort-drawing]');

describe('effort steps', () => {
  it('snaps a track position to the nearest level', () => {
    expect(effortStepFromRatio(-0.4, 4)).toBe(0);
    expect(effortStepFromRatio(0.2, 4)).toBe(1);
    expect(effortStepFromRatio(0.55, 4)).toBe(2);
    expect(effortStepFromRatio(1.7, 4)).toBe(3);
    expect(effortStepFromRatio(Number.NaN, 4)).toBe(0);
  });

  it('maps keys to steps and ignores other keys', () => {
    expect(nextEffortStep(1, 'ArrowRight', 4)).toBe(2);
    expect(nextEffortStep(3, 'ArrowUp', 4)).toBe(3);
    expect(nextEffortStep(0, 'ArrowLeft', 4)).toBe(0);
    expect(nextEffortStep(2, 'Home', 4)).toBe(0);
    expect(nextEffortStep(0, 'End', 4)).toBe(3);
    expect(nextEffortStep(1, 'a', 4)).toBeNull();
  });

  it('a level of another model is where this one goes', () => {
    expect(nearestEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(nearestEffort('minimal', ['none', 'low'])).toBe('low');
    expect(nearestEffort('xhigh', ['high', 'max'])).toBe('high');
    expect(nearestEffort('medium', [])).toBeNull();
    // Only a person starts helpers.
    expect(nearestEffort('max', ['low', 'ultra'])).toBe('low');
    expect(nearestEffort('ultra', ['low', 'max'])).toBe('max');
  });

  it('the maximum is the last level of each model, and one level alone is none', () => {
    expect(isMaximumEffort('high', ['low', 'medium', 'high'])).toBe(true);
    expect(isMaximumEffort('high', ['low', 'high', 'max'])).toBe(false);
    expect(isMaximumEffort('high', ['high'])).toBe(false);
    expect(isMaximumEffort('high', undefined)).toBe(false);
    // `ultra` adds helpers, not thought.
    expect(isMaximumEffort('max', ['high', 'max', 'ultra'])).toBe(true);
    expect(isMaximumEffort('ultra', ['high', 'max', 'ultra'])).toBe(true);
    expect(isMaximumEffort('high', ['high', 'max', 'ultra'])).toBe(false);
  });
});

describe('EffortSlider', () => {
  it('is a slider that speaks the level name and moves with the keyboard', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const slider = screen.getByRole('slider', { name: 'Effort' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Medium');
    expect(slider).toHaveAttribute('aria-valuemax', '3');

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider).toHaveAttribute('aria-valuetext', 'High');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Max');
    fireEvent.keyDown(slider, { key: 'End' });
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(onChange.mock.calls.map(([effort]) => effort)).toEqual(['high', 'max', 'low']);
  });

  it('ignores input when disabled', () => {
    const onChange = vi.fn();
    render(
      <EffortSlider
        disabled
        aria-label="Effort"
        labels={labels}
        levels={four}
        value="low"
        onValueChange={onChange}
      />,
    );
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the name of the level and one dot per level of the model (L04 §5.6)', () => {
    const { container } = render(<Harness levels={['low', 'high']} initial="low" />);
    expect(screen.getByText('Low')).toBeInTheDocument();
    expect(container.querySelectorAll('.effort-dot')).toHaveLength(2);
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuemax', '1');
  });

  it('renders nothing for a model without reasoning control, or one that nobody knows', () => {
    const common = { 'aria-label': 'Effort', labels, onValueChange: vi.fn() };
    for (const levels of [[], undefined]) {
      const { container } = render(<EffortSlider {...common} value="medium" levels={levels} />);
      expect(container).toBeEmptyDOMElement();
    }
  });

  it('draws at the last level of the model only, and goes away below it', async () => {
    render(<Harness levels={['low', 'medium', 'high']} initial="medium" />);
    expect(drawing()).toBeNull();
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'End' });
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'High');
    expect(drawing()).toHaveAttribute('data-effort-drawing', 'lattice');
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowLeft' });
    await waitFor(() => expect(drawing()).toBeNull());
  });

  it('ultra is above max, with a drawing of its own and a line on what it does (ADR 0210)', async () => {
    render(<Harness levels={['high', 'max', 'ultra']} initial="max" />);
    const slider = screen.getByRole('slider');
    expect(drawing()).toHaveAttribute('data-effort-drawing', 'lattice');
    expect(screen.queryByText('Helpers work too.')).toBeNull();
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Ultra');
    expect(slider).toHaveAccessibleDescription('Helpers work too.');
    await waitFor(() => expect(drawing()).toHaveAttribute('data-effort-drawing', 'swarm'));
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    await waitFor(() => expect(drawing()).toHaveAttribute('data-effort-drawing', 'lattice'));
    expect(slider).not.toHaveAccessibleDescription();
  });

  it('the plate is the slider too: a press on it picks the level under it', () => {
    const onChange = vi.fn();
    const { container } = render(<Harness onChange={onChange} />);
    const line = container.querySelector('.effort-steps');
    vi.spyOn(line as Element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 316, 28));
    Element.prototype.setPointerCapture = vi.fn();
    fireEvent.pointerDown(container.querySelector('.effort-plate') as Element, {
      button: 0,
      clientX: 210,
    });
    expect(onChange).toHaveBeenCalledWith('high');
  });
});

describe('EffortPill', () => {
  it('shows the label and marks its level', () => {
    render(<EffortPill effort="max" label="Max" />);
    expect(screen.getByText('Max')).toHaveAttribute('data-effort', 'max');
  });
});

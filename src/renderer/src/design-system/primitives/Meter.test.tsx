import { render, screen } from '@testing-library/react';
import { Meter, meterTone } from './Meter';
import { RingProgress } from './RingProgress';

describe('meterTone', () => {
  it('is neutral below the warning threshold', () => {
    expect(meterTone(0.5)).toBe('neutral');
    expect(meterTone(0.79)).toBe('neutral');
  });

  it('warns from warnAt and turns danger from criticalAt', () => {
    expect(meterTone(0.8)).toBe('warning');
    expect(meterTone(0.94)).toBe('warning');
    expect(meterTone(0.95)).toBe('danger');
    expect(meterTone(1)).toBe('danger');
  });

  it('honours custom thresholds', () => {
    expect(meterTone(0.6, 0.5, 0.7)).toBe('warning');
    expect(meterTone(0.7, 0.5, 0.7)).toBe('danger');
  });
});

describe('Meter', () => {
  it('clamps the value and exposes it to assistive tech', () => {
    render(<Meter value={1.4} aria-label="Context" />);
    const meter = screen.getByRole('meter', { name: 'Context' });
    expect(meter).toHaveAttribute('aria-valuenow', '100');
    expect(meter).toHaveAttribute('data-tone', 'danger');
  });

  it('shares thresholds with RingProgress', () => {
    render(<RingProgress value={0.85} aria-label="Ring" />);
    expect(screen.getByRole('meter', { name: 'Ring' })).toHaveAttribute('data-tone', 'warning');
  });

  it('is decorative without an accessible name', () => {
    const { container } = render(<Meter value={0.5} />);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
  });
});

import { render, screen } from '@testing-library/react';
import { formatKeys, Kbd } from './Kbd';

describe('Kbd', () => {
  it('renders mod as ⌘ on macOS, joined tightly', () => {
    render(<Kbd keys={['mod', 'k']} platform="mac" data-testid="kbd" />);
    expect(screen.getByTestId('kbd')).toHaveTextContent('⌘K');
  });

  it('renders mod as Ctrl elsewhere', () => {
    render(<Kbd keys={['mod', 'K']} platform="win" data-testid="kbd" />);
    expect(screen.getByTestId('kbd')).toHaveTextContent('CtrlK');
    expect(formatKeys(['mod', 'K'], 'linux')).toEqual(['Ctrl', 'K']);
  });

  it('maps modifiers and special keys per platform', () => {
    expect(formatKeys(['shift', 'alt', 'enter', 'esc'], 'mac')).toEqual(['⇧', '⌥', '↵', 'esc']);
    expect(formatKeys(['shift', 'alt', 'enter', 'esc'], 'win')).toEqual([
      'Shift',
      'Alt',
      '↵',
      'Esc',
    ]);
  });

  it('keeps unknown multi-letter keys as given', () => {
    expect(formatKeys(['F5', 'PageUp'], 'win')).toEqual(['F5', 'PageUp']);
  });
});

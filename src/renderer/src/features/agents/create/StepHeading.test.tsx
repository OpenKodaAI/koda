import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StepHeading } from './StepHeading';

describe('StepHeading', () => {
  it('takes focus when the focused control went away', () => {
    render(<StepHeading title="Give it an identity" />);
    expect(screen.getByRole('heading', { name: 'Give it an identity' })).toHaveFocus();
  });

  it('leaves focus where it is otherwise', () => {
    render(
      <>
        <button type="button">Next</button>
        <StepHeading title="Choose its brain" />
      </>,
    );
    // Rendered after the button got focus: re-render the heading with the button focused.
    const next = screen.getByRole('button', { name: 'Next' });
    next.focus();
    const { unmount } = render(<StepHeading title="Review" />);
    expect(next).toHaveFocus();
    unmount();
  });
});

import { act, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useHold } from './use-hold';

function Form({ busy }: { busy: boolean }) {
  const ref = useHold<HTMLDivElement>(busy);
  return (
    <>
      <div ref={ref}>
        <input aria-label="Name" />
      </div>
      <button>Cancel</button>
    </>
  );
}

it('holds a form while its command is on the way and gives the focus back', () => {
  const { rerender } = render(<Form busy={false} />);
  const name = screen.getByLabelText('Name');
  act(() => name.focus());
  rerender(<Form busy />);
  expect(name.closest('[inert]')).not.toBeNull();
  // What a browser does with the focus of a field that became inert.
  act(() => name.blur());
  rerender(<Form busy={false} />);
  expect(name.closest('[inert]')).toBeNull();
  expect(name).toHaveFocus();
});

it('leaves the focus where the person took it meanwhile', () => {
  const { rerender } = render(<Form busy={false} />);
  act(() => screen.getByLabelText('Name').focus());
  rerender(<Form busy />);
  act(() => screen.getByRole('button').focus());
  rerender(<Form busy={false} />);
  expect(screen.getByRole('button')).toHaveFocus();
});

import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { Avatar } from './Avatar';

it('names the person', () => {
  render(<Avatar name="Ada Lovelace" />);
  expect(screen.getByRole('img', { name: 'Ada Lovelace' })).toHaveTextContent('AL');
});

it('is a decoration while nobody has a name', () => {
  const { container } = render(<Avatar name=" " />);
  expect(screen.queryByRole('img', { hidden: true })).not.toBeInTheDocument();
  expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
});

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageNav } from './PageNav';

const items = [
  { id: 'one', label: 'One' },
  { id: 'two', label: 'Two', apart: true },
];

it('marks the open page and tells which one was chosen', () => {
  const onSelect = vi.fn();
  render(<PageNav label="Pages" items={items} value="one" onSelect={onSelect} compact={false} />);
  expect(screen.getByRole('navigation', { name: 'Pages' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'One' })).toHaveAttribute('aria-current', 'page');
  const other = screen.getByRole('button', { name: 'Two' });
  expect(other).not.toHaveAttribute('aria-current');
  fireEvent.click(other);
  expect(onSelect).toHaveBeenCalledWith('two');
});

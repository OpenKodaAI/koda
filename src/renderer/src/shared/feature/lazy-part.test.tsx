import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { lazyPage, preloadParts } from '.';

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{`count ${String(count)}`}</button>;
}

it('L27 AC 8: loads the code of a page with its first visit and shows a placeholder meanwhile', async () => {
  const load = vi.fn(() => Promise.resolve({ Counter }));
  const page = lazyPage(load, 'Counter');
  expect(load).not.toHaveBeenCalled();
  const { container, rerender } = render(page);
  expect(container.querySelector('[data-skeleton]')).not.toBeNull();
  const button = await screen.findByRole('button', { name: 'count 0' });
  act(() => button.click());
  rerender(page);
  expect(screen.getByRole('button', { name: 'count 1' })).toBe(button);
  expect(load).toHaveBeenCalledTimes(1);
});

it('draws a page at once when its code was loaded before, and survives one that cannot load', async () => {
  lazyPage(() => Promise.reject<{ Counter: typeof Counter }>(new Error('gone')), 'Counter');
  const page = lazyPage(() => Promise.resolve({ Counter }), 'Counter');
  await preloadParts();
  render(page);
  expect(screen.getByRole('button', { name: 'count 0' })).toBeInTheDocument();
});

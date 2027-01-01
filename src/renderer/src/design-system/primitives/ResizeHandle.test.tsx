import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResizeHandle } from './ResizeHandle';

describe('ResizeHandle', () => {
  it('resizes with arrow keys, in the direction of its side', async () => {
    const user = userEvent.setup();
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    const { rerender } = render(
      <ResizeHandle side="right" label="Resize" onResize={onResize} onResizeEnd={onResizeEnd} />,
    );
    const handle = screen.getByRole('separator', { name: 'Resize' });
    handle.focus();

    await user.keyboard('{ArrowRight}');
    expect(onResize).toHaveBeenLastCalledWith(8);
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(onResize).toHaveBeenLastCalledWith(-32);
    expect(onResizeEnd).toHaveBeenCalledTimes(2);

    rerender(<ResizeHandle side="left" label="Resize" onResize={onResize} step={10} />);
    await user.keyboard('{ArrowRight}');
    expect(onResize).toHaveBeenLastCalledWith(-10);
  });
});

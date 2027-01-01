import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { FakeMainClock } from './fake-core.test-support';
import { recoverWindow } from './window-recovery';

/** A page of Koda that ended by itself comes back (L01 §6). */

function rig(answer: 'open' | 'quit' = 'open') {
  const clock = new FakeMainClock();
  const contents = Object.assign(new EventEmitter(), { reload: vi.fn() });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
  });
  const ask = vi.fn(async () => answer);
  const quit = vi.fn();
  recoverWindow(window as never, { clock, ask, quit, log: () => undefined });
  const end = (reason = 'crashed') => contents.emit('render-process-gone', {}, { reason });
  return { clock, contents, ask, quit, end };
}

it('L01 §6, R5675: loads the page again after a crash, and not after a normal end', () => {
  const t = rig();
  t.end('clean-exit');
  expect(t.contents.reload).not.toHaveBeenCalled();
  t.end();
  expect(t.contents.reload).toHaveBeenCalledOnce();
  expect(t.ask).not.toHaveBeenCalled();
});

it('L01 §6, R5675: asks before the fourth start in a minute', async () => {
  const t = rig();
  for (let n = 0; n < 3; n++) t.end('oom');
  expect(t.contents.reload).toHaveBeenCalledTimes(3);
  t.end();
  expect(t.contents.reload).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(t.contents.reload).toHaveBeenCalledTimes(4));
  expect(t.ask).toHaveBeenCalledOnce();
  t.clock.advance(60_001);
  t.end();
  expect(t.contents.reload).toHaveBeenCalledTimes(5);
  expect(t.ask).toHaveBeenCalledOnce();
});

it('L01 §6, R5675: ends when the person chose it', async () => {
  const t = rig('quit');
  for (let n = 0; n < 4; n++) t.end();
  await vi.waitFor(() => expect(t.quit).toHaveBeenCalledOnce());
  expect(t.contents.reload).toHaveBeenCalledTimes(3);
});

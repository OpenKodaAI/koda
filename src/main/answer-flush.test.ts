import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_FLUSH_CHANNEL, ANSWER_FLUSHED_CHANNEL } from '@koda/contracts/desktop-ipc';
import { AnswerBarrier, ANSWER_TIMEOUT_MS } from './answer-flush';

vi.mock('electron', () => ({
  MessageChannelMain: class {
    port1 = Object.assign(new EventEmitter(), { start: vi.fn(), close: vi.fn() });
    port2 = {
      accept: () => this.port1.emit('message', { data: ANSWER_FLUSHED_CHANNEL }),
      refuse: () => this.port1.emit('message', { data: null }),
      vanish: () => this.port1.emit('close'),
    };
  },
}));

interface Reply {
  accept(): void;
  refuse(): void;
  vanish(): void;
}

function fixture() {
  const replies: Reply[] = [];
  const postMessage = vi.fn((_channel: string, _payload: unknown, [port]: [Reply]) =>
    replies.push(port),
  );
  const contents = Object.assign(new EventEmitter(), {
    postMessage,
    isCrashed: () => false,
    getURL: (): string => 'app://koda/index.html',
    reload: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    close: vi.fn(),
    destroy: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  });
  const confirm = vi.fn(async (_signal: AbortSignal) => false);
  const barrier = new AnswerBarrier(confirm, () => false);
  barrier.watch(window as unknown as BrowserWindow);
  return { window, contents, confirm, barrier, postMessage, replies };
}

describe('desktop answer flush (L01 §5.5)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('L01 §5.1: quitting before the first navigation cannot lose a held answer', async () => {
    const { barrier, contents, confirm, postMessage } = fixture();
    contents.getURL = () => 'about:blank';
    const quit = barrier.flushAll(false);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await quit).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('retains the delivery warning for a previously loaded window even if the URL becomes blank', async () => {
    const { barrier, contents, confirm } = fixture();
    contents.emit('did-finish-load');
    contents.getURL = () => 'about:blank';
    const quit = barrier.flushAll(false);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await quit).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('L01 §5.5, R5675: a page that ended and starts again has no answer to wait for', async () => {
    const { barrier, contents, postMessage, replies } = fixture();
    contents.emit('did-finish-load');
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(await barrier.flushAll(false)).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
    contents.emit('did-finish-load');
    const quit = barrier.flushAll(false);
    replies[0]?.accept();
    expect(await quit).toBe(true);
    expect(postMessage).toHaveBeenCalledOnce();
  });

  it('L01 §5.5, R5675: a page that ends during the question lets the quit go on', async () => {
    const { barrier, contents, confirm, replies } = fixture();
    contents.emit('did-finish-load');
    const quit = barrier.flushAll(false);
    // The port closes with the process, before Electron tells that it is gone.
    replies[0]?.vanish();
    await vi.advanceTimersByTimeAsync(50);
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(await quit).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('L01 §5.5, R5675: the end of a page that comes late closes the question and lets the quit go on', async () => {
    const { barrier, contents, confirm } = fixture();
    // As the native box: it says "cancel" when its signal closes it.
    confirm.mockImplementation(
      (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(false))),
    );
    contents.emit('did-finish-load');
    const quit = barrier.flushAll(false);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(confirm).toHaveBeenCalledOnce();
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(await quit).toBe(true);
  });

  it('a page that goes without an answer keeps the window open', async () => {
    const { barrier, confirm, replies } = fixture();
    const quit = barrier.flushAll(false);
    replies[0]?.vanish();
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await quit).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('waits for a window-specific acknowledgement and reuses an outstanding request', async () => {
    const { window, postMessage, replies, barrier } = fixture();
    const preventDefault = vi.fn();
    window.emit('close', { preventDefault });
    const quit = barrier.flushAll(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(ANSWER_FLUSH_CHANNEL, null, [replies[0]]);
    expect(window.close).not.toHaveBeenCalled();
    replies[0]?.accept();
    expect(await quit).toBe(true);
    expect(window.close).toHaveBeenCalledOnce();
  });

  it('a refusal keeps the window and its notice visible, a later reload can succeed', async () => {
    const { contents, replies, confirm } = fixture();
    contents.emit('will-prevent-unload', { preventDefault: vi.fn() });
    replies[0]?.refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(contents.reload).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    contents.emit('will-prevent-unload', { preventDefault: vi.fn() });
    replies[1]?.accept();
    await vi.advanceTimersByTimeAsync(0);
    expect(contents.reload).toHaveBeenCalledOnce();
  });

  it('never silently exits after a timeout, and a late acknowledgement cannot release a retry', async () => {
    const { barrier, replies, confirm } = fixture();
    const first = barrier.flushAll(false);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await first).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    const retry = barrier.flushAll(false);
    replies[0]?.accept();
    replies[1]?.refuse();
    expect(await retry).toBe(false);
    confirm.mockResolvedValueOnce(true);
    const last = barrier.flushAll(false);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await last).toBe(true);
  });

  it('a confirmed close on a silent renderer cannot turn into a reload', async () => {
    const { window, confirm } = fixture();
    confirm.mockResolvedValueOnce(true);
    window.emit('close', { preventDefault: vi.fn() });
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(window.destroy).toHaveBeenCalledOnce();
  });

  it('OS shutdown attempts the flush within the deadline and never opens a dialog', async () => {
    const { barrier, confirm } = fixture();
    const shutdown = barrier.flushAll(true);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT_MS);
    expect(await shutdown).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(ANSWER_TIMEOUT_MS).toBeLessThan(5_000);
  });
});

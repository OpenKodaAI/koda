import { expect, it, vi } from 'vitest';
import { terminalInput, terminalReader } from './terminal-io';

it('L20 AC 17: the xterm write callback gates stream acknowledgement and unmount releases it', async () => {
  const callbacks: Array<() => void> = [];
  const display = {
    reset: vi.fn(),
    write: vi.fn((_text: string, done: () => void) => callbacks.push(done)),
  };
  const status = vi.fn();
  const reader = terminalReader(display, status);
  const applied = vi.fn();
  const pending = reader
    .frame({ type: 'snapshot', value: { kind: 'snapshot', seq: 7, data: 'screen' }, cursor: 7 })
    .then(applied);
  await Promise.resolve();
  expect(applied).not.toHaveBeenCalled();
  expect(display.reset).toHaveBeenCalledOnce();
  callbacks.shift()?.();
  await pending;
  await reader.frame({ type: 'lagged', resumeAfter: 7 });
  await reader.frame({
    type: 'items',
    items: [{ kind: 'output', seq: 7, data: 'duplicate' }],
    cursor: 7,
  });
  expect(display.write).toHaveBeenCalledTimes(1);
  const next = reader.frame({
    type: 'items',
    cursor: 8,
    items: [
      { kind: 'output', seq: 8, data: 'new' },
      { kind: 'exit', code: 1 },
    ],
  });
  expect(display.write).toHaveBeenLastCalledWith('new', expect.any(Function));
  reader.dispose();
  await next;
  expect(status).not.toHaveBeenCalledWith('exited', 1);
});

it('L20 AC 17: a full resync accepts a fresh sequence, exit disables input, interruptions surface', async () => {
  const display = { reset: vi.fn(), write: vi.fn((_text: string, done: () => void) => done()) };
  const status = vi.fn();
  const reader = terminalReader(display, status);
  await reader.frame({
    type: 'snapshot',
    cursor: 11,
    value: { kind: 'snapshot', seq: 11, data: 'prior' },
  });
  await reader.frame({ type: 'resync', head: 0 });
  await reader.frame({
    type: 'items',
    cursor: 1,
    items: [
      { kind: 'output', seq: 1, data: 'fresh' },
      { kind: 'exit', code: null },
    ],
  });
  expect(display.reset).toHaveBeenCalledTimes(2);
  expect(display.write).toHaveBeenLastCalledWith('fresh', expect.any(Function));
  expect(status).toHaveBeenLastCalledWith('exited', null);
  await reader.frame({ type: 'end', reason: 'completed' });
  expect(status).toHaveBeenLastCalledWith('exited', null);
  await reader.frame({ type: 'end', reason: 'revoked' });
  expect(status).toHaveBeenLastCalledWith('unavailable');
});

it('L20 AC 17: splits a paste at UTF-8 boundaries and serializes subsequent keystrokes', async () => {
  const payload = 'x'.repeat(65535) + '東京𐍈' + 'x'.repeat(66000);
  const writes: string[] = [];
  let proceed: (ok: boolean) => void = () => undefined;
  const first = new Promise<boolean>((resolve) => {
    proceed = resolve;
  });
  const input = terminalInput(async (data) => {
    writes.push(data);
    return writes.length === 1 ? first : true;
  }, vi.fn());
  input.accept(payload);
  input.accept('return');
  expect(writes).toHaveLength(1);
  proceed(true);
  await vi.waitFor(() => expect(writes.join('')).toBe(payload + 'return'));
  expect(writes.every((chunk) => new TextEncoder().encode(chunk).length <= 65536)).toBe(true);
});

it('L20 §5.13: refuses an oversized paste as a unit and never sends pending input after a refusal or unmount', async () => {
  const refuse = vi.fn();
  const write = vi.fn(async (_data: string) => false);
  const input = terminalInput(write, refuse);
  input.accept('x'.repeat(2 * 1024 * 1024 + 1));
  expect(write).not.toHaveBeenCalled();
  expect(refuse).toHaveBeenCalledWith('tooLarge');
  const next = terminalInput(write, refuse);
  next.accept('first');
  next.accept('second');
  await vi.waitFor(() => expect(refuse).toHaveBeenCalledWith('failed'));
  expect(write).toHaveBeenCalledTimes(1);
  next.accept('third');
  expect(write).toHaveBeenCalledTimes(1);
  const live = terminalInput(write, refuse);
  live.accept('a');
  live.accept('b');
  live.dispose();
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(2);
});

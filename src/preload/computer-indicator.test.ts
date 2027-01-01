// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from 'vitest';

type Listener = (event: unknown, words: Record<string, string>) => void;
const ipc = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn() }));
vi.mock('electron', () => ({ ipcRenderer: ipc }));

let draw: (words: Record<string, string>) => void;
beforeAll(async () => {
  await import('./computer-indicator');
  const [, listener] = ipc.on.mock.calls[0] as [string, Listener];
  draw = (words) => listener({}, words);
});

it('L23 §5.7: the sign shows who has the screen, what runs now and the keys that stop it', () => {
  const words = { title: 'Nova controls this computer', stop: 'Stop', hint: 'or press X' };
  const part = (id: string) => document.getElementById(id)?.textContent;
  draw({ ...words, action: '' });
  expect([part('text'), part('hint')]).toEqual(['Nova controls this computer', 'or press X']);
  draw({ ...words, action: 'Uses the <b>pointer</b>' });
  expect(part('text')).toBe('Nova controls this computer · Uses the <b>pointer</b>');
  expect(document.querySelector('b')).toBeNull();
  draw({ ...words, action: '' });
  expect(part('text')).toBe('Nova controls this computer');
  // One sign, drawn three times.
  expect(document.querySelectorAll('button')).toHaveLength(1);
  expect(ipc.send.mock.calls).toEqual(Array(3).fill(['koda:sign-drawn']));
});

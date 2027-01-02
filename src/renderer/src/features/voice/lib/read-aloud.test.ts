import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { readAloud, spokenWords, stopReading, useReading, useSystemVoice } from './read-aloud';

const speak = vi.fn();
const cancel = vi.fn();
let voices: object[] = [];
class Utterance extends EventTarget {
  voice?: { name: string };
  lang = '';
  constructor(readonly text: string) {
    super();
  }
}
beforeEach(() => {
  voices = [
    { name: 'Cloud', lang: 'pt-BR', localService: false, default: true },
    { name: 'Luciana', lang: 'pt-BR', localService: true, default: false },
    { name: 'Samantha', lang: 'en-US', localService: true, default: true },
  ];
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal(
    'speechSynthesis',
    Object.assign(new EventTarget(), { getVoices: () => voices, speak, cancel }),
  );
});
afterEach(() => {
  act(() => stopReading());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const last = () => speak.mock.lastCall?.[0] as Utterance;

it('R5936: reads with a voice of the system in the language of the app, never with a remote one', () => {
  const { result } = renderHook(() => useReading());
  act(() => readAloud('m1', '**Olá**, mundo', 'pt-BR'));
  expect(last()).toMatchObject({ text: 'Olá, mundo', lang: 'pt-BR', voice: { name: 'Luciana' } });
  expect(result.current).toBe('m1');
  act(() => void last().dispatchEvent(new Event('end')));
  expect(result.current).toBeUndefined();
});

it('stops one reading before the next, and the end of the first does not end the second', () => {
  const { result } = renderHook(() => useReading());
  act(() => readAloud('m1', 'One', 'en'));
  const first = last();
  act(() => readAloud('m2', 'Two', 'en'));
  expect(cancel).toHaveBeenCalledOnce();
  act(() => void first.dispatchEvent(new Event('end')));
  expect(result.current).toBe('m2');
  act(() => stopReading());
  expect(result.current).toBeUndefined();
});

it('offers nothing when every voice is remote, and hears of voices that come later', () => {
  const all = voices;
  voices = all.slice(0, 1);
  const { result } = renderHook(() => useSystemVoice('en'));
  expect(result.current).toBeUndefined();
  readAloud('m1', 'One', 'en');
  expect(speak).not.toHaveBeenCalled();
  voices = all;
  act(() => void speechSynthesis.dispatchEvent(new Event('voiceschanged')));
  expect(result.current).toBe('Samantha');
});

it.each([
  ['# Title\n\nSome *soft* and __loud__ `code`', 'Title\nSome soft and loud code'],
  ['- [x] Done\n- See [the docs](https://example.com)', 'Done\nSee the docs'],
  ['```ts\nconst a = 1;\n```', 'const a = 1;'],
  ['snake_case_name and 2 * 3 * 4', 'snake_case_name and 2 * 3 * 4'],
])('says the words of a message without its marks: %s', (markdown, said) => {
  expect(spokenWords(markdown)).toBe(said);
});

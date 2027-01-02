import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { askForMicrophone, permissionPlace, problemOf } from './microphone';

let h: Harness;
beforeEach(() => {
  h = createHarness();
  setDataLayerForTests(h.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
  vi.restoreAllMocks();
});

it.each([
  ['NotAllowedError', 'refused'],
  ['SecurityError', 'refused'],
  ['NotFoundError', 'none'],
  ['OverconstrainedError', 'none'],
  ['NotReadableError', 'busy'],
  ['AbortError', 'busy'],
  ['TypeError', 'unknown'],
])('L14 §5.5.2: %s of the browser means %s', (name, problem) => {
  expect(problemOf(new DOMException('', name))).toBe(problem);
});

it.each([
  ['granted', undefined],
  ['denied', 'refused'],
  ['restricted', 'managed'],
] as const)('asks the system before the desktop records: %s', async (answer, problem) => {
  const { speech } = h.core.state.voice;
  speech.microphone = 'not-determined';
  speech.answer = answer;
  expect(await askForMicrophone('desktop')).toBe(problem);
  expect(h.callsTo('voice.allowMicrophone').map((c) => c.input)).toMatchObject([{ action: 'ask' }]);
});

it('asks nobody in a browser or on a phone, where the browser does it', async () => {
  expect(await askForMicrophone('web')).toBeUndefined();
  expect(await askForMicrophone('pwa')).toBeUndefined();
  expect(h.callsTo('voice.allowMicrophone')).toHaveLength(0);
  expect(permissionPlace('pwa')).toBe('browser');
});

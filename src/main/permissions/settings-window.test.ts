import { beforeEach, expect, it } from 'vitest';
import { FakeMainClock } from '../fake-core.test-support';
import { watchSettings, type SettingsSeen } from './settings-window';

const box = { x: 10, y: 20, width: 700, height: 500 };
const seen = (more: Partial<SettingsSeen> = {}): SettingsSeen => ({ open: true, box, ...more });
const gone: SettingsSeen = { open: false, box: null };

let clock: FakeMainClock;
let now: SettingsSeen | undefined;
let told: SettingsSeen[];
let stop: () => void;

beforeEach(() => {
  clock = new FakeMainClock();
  now = gone;
  told = [];
  stop = watchSettings({ clock, read: () => now }, (next) => told.push(next));
});

it('waits for settings that open slowly', () => {
  clock.advance(10_000);
  expect(told).toEqual([]);
  now = seen();
  clock.advance(100);
  expect(told).toEqual([seen()]);
});

it('tells each move once', () => {
  now = seen();
  clock.advance(500);
  now = seen({ box: { ...box, x: 40 } });
  clock.advance(500);
  expect(told).toEqual([seen(), seen({ box: { ...box, x: 40 } })]);
});

it('takes a short gap for a change of page', () => {
  now = seen();
  clock.advance(100);
  now = gone;
  clock.advance(1_000);
  now = seen();
  clock.advance(100);
  expect(told).toEqual([seen()]);
});

it('tells a hidden window from a closed one', () => {
  now = seen();
  clock.advance(100);
  now = seen({ box: null });
  clock.advance(5_000);
  expect(told.slice(1)).toEqual([{ open: true, box: null }]);
  now = gone;
  clock.advance(1_300);
  expect(told.slice(2)).toEqual([gone]);
});

it('tells nothing without somebody who can look, and nothing after the end', () => {
  now = undefined;
  clock.advance(1_000);
  now = seen();
  clock.advance(1_000);
  expect(told).toEqual([]);
  const again = watchSettings({ clock, read: () => now }, (next) => told.push(next));
  again();
  stop();
  clock.advance(1_000);
  expect(told).toEqual([]);
});

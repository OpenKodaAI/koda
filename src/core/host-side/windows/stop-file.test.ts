import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { onStopFile, STOP_FILE } from './stop-file';

function watched() {
  const { path, cleanup } = tempDir('koda-stop-');
  onTestFinished(cleanup);
  const clock = new FakeClock();
  const stop = vi.fn();
  return { path, clock, stop, cancel: onStopFile(path, clock, stop) };
}

it('ends the Core once when its desktop asks for it', () => {
  const { path, clock, stop } = watched();
  clock.advance(5_000);
  expect(stop).not.toHaveBeenCalled();
  writeFileSync(join(path, STOP_FILE), '');
  clock.advance(500);
  clock.advance(5_000);
  expect(stop).toHaveBeenCalledTimes(1);
});

it('does nothing for a folder of that name, or when nobody listens any more', () => {
  const { path, clock, stop, cancel } = watched();
  mkdirSync(join(path, STOP_FILE));
  clock.advance(5_000);
  expect(stop).not.toHaveBeenCalled();
  cancel();
  const other = watched();
  other.cancel();
  writeFileSync(join(other.path, STOP_FILE), '');
  other.clock.advance(5_000);
  expect(other.stop).not.toHaveBeenCalled();
});

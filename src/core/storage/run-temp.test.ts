import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { FakeClock } from '../kernel';
import { tempDir } from '../kernel/testing';
import { RUN_CACHE_MS, createRunTemp } from './run-temp';

/** The folder of what runs keep for a while (L02 §5.1, §5.7, R5646). */

function setUp(over: { uid?: number; name?: string } = {}) {
  const { path, cleanup } = tempDir('koda-runs-');
  onTestFinished(cleanup);
  const [temp, dataDir] = [join(path, 'temp'), join(path, over.name ?? 'data')];
  for (const dir of [temp, dataDir]) mkdirSync(dir);
  const clock = new FakeClock();
  const make = (data = dataDir) =>
    createRunTemp({
      ...{ temp, dataDir: data, clock, instanceId: () => '01J0000000000000000000INST' },
      ...('uid' in over ? { uid: over.uid } : {}),
    });
  return { temp, dataDir, clock, make, path };
}

describe('the folder for temporary files of runs', () => {
  it('has a name of its own for each data directory, the same one after a restart', () => {
    const { temp, make, path } = setUp();
    const root = make().root();
    expect(dirname(root)).toBe(temp);
    expect(make().root()).toBe(root);
    mkdirSync(join(path, 'copy'));
    expect(make(join(path, 'copy')).root()).not.toBe(root);
  });

  it.skipIf(process.platform === 'win32')('can be read by nobody else, and is made again', () => {
    const { make } = setUp();
    const runs = make();
    const root = runs.root();
    chmodSync(root, 0o755);
    expect(runs.root()).toBe(root);
    expect(lstatSync(root).mode & 0o777).toBe(0o700);
    rmSync(root, { recursive: true });
    expect(lstatSync(runs.open('run_1')).mode & 0o777).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')(
    'is another one when something of somebody else has the name',
    () => {
      const { make, path } = setUp();
      const root = make().root();
      renameSync(root, join(path, 'theirs'));
      symlinkSync(join(path, 'theirs'), root);
      const other = make().root();
      expect(other).not.toBe(root);
      expect(lstatSync(other).isDirectory()).toBe(true);
      expect(readdirSync(join(path, 'theirs'))).toEqual([]);
      const stranger = setUp({ uid: (process.getuid?.() ?? 0) + 1 });
      expect(() => readdirSync(stranger.make().root())).not.toThrow();
      expect(readdirSync(stranger.temp)).toHaveLength(2);
    },
  );

  it('keeps a package cache while a checkout uses it, and 14 days longer', async () => {
    const { make, clock } = setUp();
    const runs = make();
    const [used, old] = [runs.cache('wtr_used'), runs.cache('wtr_old')];
    clock.advance(RUN_CACHE_MS);
    runs.cache('wtr_used');
    clock.advance(1);
    await runs.sweep(() => false);
    expect([existsSync(used), existsSync(old)]).toEqual([true, false]);
  });

  it('gives up runs that nobody needs, and what a stopped Core left of a checkpoint', async () => {
    const { make, clock } = setUp();
    const runs = make();
    for (const id of ['run_a', 'run_b']) writeFileSync(join(runs.open(id), 'file'), 'x');
    const index = join(runs.root(), 'checkpoints', 'one');
    mkdirSync(index, { recursive: true });
    const at = new Date(clock.now() - 86_400_001);
    utimesSync(index, at, at);
    await runs.sweep((id) => id === 'run_b');
    expect(readdirSync(runs.root()).sort()).toEqual(['checkpoints', 'run_b']);
    expect(existsSync(index)).toBe(false);
    runs.remove();
    expect(existsSync(join(runs.root(), 'run_b'))).toBe(false);
  });
});

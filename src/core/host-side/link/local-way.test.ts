import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { localWayName } from '../../link';
import { localWays } from './local-way';

const ORIGIN = 'http://127.0.0.1:11434';

function folder() {
  const run = mkdtempSync(join(tmpdir(), 'koda-run-'));
  onTestFinished(() => rmSync(run, { recursive: true, force: true }));
  return { run, at: join(run, localWayName(ORIGIN)) };
}

it('L24b §5.15: a host finds the way of each server by its origin', async () => {
  const { run, at } = folder();
  const wayTo = localWays(run, () => true);
  expect(await wayTo(ORIGIN)).toBeUndefined();
  writeFileSync(`${at}.port`, '40123\n');
  expect(await wayTo(ORIGIN)).toEqual({ port: 40_123 });
  expect(await wayTo('http://127.0.0.1:1234')).toBeUndefined();
  writeFileSync(`${at}.sock`, '');
  expect(await wayTo(ORIGIN)).toEqual({ socketPath: `${at}.sock` });
});

it('L24b §5.15: a port counts only while the desktop is there, because then nobody else has it', async () => {
  const { run, at } = folder();
  writeFileSync(`${at}.port`, '40123\n');
  let linked = true;
  const wayTo = localWays(run, () => linked);
  expect(await wayTo(ORIGIN)).toEqual({ port: 40_123 });
  linked = false;
  expect(await wayTo(ORIGIN)).toBeUndefined();
});

it.each(['', '0', '70000', 'x', '80; rm'])('a port file with "%s" leads nowhere', async (text) => {
  const { run, at } = folder();
  writeFileSync(`${at}.port`, text);
  expect(await localWays(run, () => true)(ORIGIN)).toBeUndefined();
});

import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import { createIdGenerator, FakeClock } from '../../kernel';
import type { HostChannel, HostLink } from '../ports';
import { openWindowsDriver } from './driver';

const ID = 'prc_01J00000000000000000000001';
const OPENED = ['at C:\\Users\\ada\\.koda', 'home C:\\Users\\ada', 'arch AMD64', 'done'];

/** A Windows host that answers each script with the next of these words, and keeps the scripts. */
async function opened(answers: readonly (readonly string[])[]) {
  const scripts: string[] = [];
  const left = [OPENED, ...answers];
  const exec = () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const exited = text(stdin).then((line) => {
      const script = Buffer.from(line.split(':')[1] ?? '', 'base64').toString('utf8');
      const mark = /Put \$Out \('(\S+) '/.exec(script)?.[1] ?? '';
      scripts.push(script);
      const words = left.shift() ?? [];
      stdout.end(words.map((one) => `${mark} ${one}\n`).join(''));
      return { code: words.length === 0 ? 1 : 0 };
    });
    const stderr = new PassThrough();
    return Promise.resolve({ stdin, stdout, stderr, exited, close() {} } as unknown as HostChannel);
  };
  const clock = new FakeClock();
  const driver = await openWindowsDriver(
    { hostId: 'hst_1', namespace: '01J0000000000000000000HOST', exec } as unknown as HostLink,
    { clock, ids: createIdGenerator(clock), builds: undefined },
    { open: [], trashDays: 7, signal: new AbortController().signal },
  );
  return { driver, removals: () => scripts.slice(1) };
}

it('L24b §5.30: asks for the removal of the files of a command again when nobody says that it is done', async () => {
  const early = await opened([[], ['done']]);
  await early.driver.discard([ID]);
  expect(early.removals()).toHaveLength(2);
  expect(early.removals()[1]).toContain(ID);
});

it('L24b §5.30: asks once when the files went, and twice at most when they stay', async () => {
  const gone = await opened([['done']]);
  await gone.driver.discard([ID]);
  expect(gone.removals()).toHaveLength(1);

  const held = await opened([[], [], ['done']]);
  await held.driver.discard([ID]);
  expect(held.removals()).toHaveLength(2);
});

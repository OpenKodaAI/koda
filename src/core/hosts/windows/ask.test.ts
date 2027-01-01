import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { FakeClock } from '../../kernel';
import type { HostChannel } from '../ports';
import { createFileQuestions, eachLine } from './ask';

type Answer = (request: { op: string }) => object | undefined;

/** A connection whose channels answer one question after the other. One without an answer is their last. */
function talks(answer: Answer) {
  const channels: { asked: string[]; closed: boolean }[] = [];
  const exec = () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const state = { asked: [] as string[], closed: false };
    let stuck = false;
    channels.push(state);
    let end: (code: number) => void = () => undefined;
    const exited = new Promise<number>((resolve) => (end = resolve));
    eachLine(stdin, (line) => {
      if (line === 'start') return;
      const request = JSON.parse(line) as { op: string };
      state.asked.push(request.op);
      const said = stuck ? undefined : answer(request);
      stuck ||= said === undefined;
      if (said) stdout.write(JSON.stringify(said) + '\n');
    });
    return Promise.resolve({
      ...{ stdin, stdout, stderr: new PassThrough(), exited },
      close() {
        state.closed = true;
        end(-1);
      },
    } as unknown as HostChannel);
  };
  return { channels, exec };
}
const tier = () => Promise.resolve({ start: () => 'start\n' } as never);
const settled = () => new Promise((resolve) => setImmediate(resolve));

it('L24b §5.30 (R5560): a question that nobody answers ends, and the next one has a new channel', async () => {
  const clock = new FakeClock();
  let silent = true;
  const link = talks(({ op }) => (silent && op === 'lstat' ? undefined : { path: op }));
  const ask = createFileQuestions(link, clock, tier);
  expect(await ask({ op: 'realpath' })).toEqual({ path: 'realpath' });

  const first = ask({ op: 'lstat' }).catch((error: unknown) => error);
  const second = ask({ op: 'realpath' }).catch((error: unknown) => error);
  await settled();
  clock.advance(29_000);
  await settled();
  expect(link.channels).toMatchObject([
    { asked: ['realpath', 'lstat', 'realpath'], closed: false },
  ]);
  clock.advance(1_000);
  expect(await first).toMatchObject({ code: 'host.unreachable' });
  expect(await second).toMatchObject({ code: 'host.unreachable' });
  expect(link.channels[0]?.closed).toBe(true);

  silent = false;
  expect(await ask({ op: 'lstat' })).toEqual({ path: 'lstat' });
  expect(link.channels).toHaveLength(2);
});

it('L24b §5.30 (R5560): counts from the answer before, and gives a copy the time of a big folder', async () => {
  const clock = new FakeClock();
  const link = talks(({ op }) => (op === 'copy' ? undefined : { path: op }));
  const ask = createFileQuestions(link, clock, tier);
  let over = false;
  const copy = ask({ op: 'copy' }).catch((error: unknown) => ((over = true), error));
  await settled();
  clock.advance(599_000);
  await settled();
  expect(over).toBe(false);
  clock.advance(1_000);
  expect(await copy).toMatchObject({ code: 'host.unreachable' });
});
